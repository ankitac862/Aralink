import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useRouter, useFocusEffect } from 'expo-router';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  AppStateStatus,
  Modal,
  RefreshControl,
  ScrollView,
  StyleSheet,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import AppDatePicker from '@/components/AppDatePicker';
import { PropertyGroupHeader } from '@/components/property-group-header';
import { ThemedText } from '@/components/themed-text';
import { fmtShortDate, toISODateLocal } from '@/lib/dateUtils';
import { ThemedView } from '@/components/themed-view';
import { useColorScheme } from '@/hooks/use-color-scheme';
import { useAuth } from '@/hooks/use-auth';
import { useManagedProperties } from '@/hooks/use-managed-properties';
import { groupByProperty } from '@/lib/groupByProperty';
import {
  DbTransaction,
  fetchTransactions,
  getTransactionAggregates,
  TransactionAggregates,
} from '@/lib/supabase';
import { getFullAddressWithUnit } from '@/lib/addressUtils';
import { RentPaymentsToVerify } from '@/components/rent-payments-to-verify';
import { usePropertyStore } from '@/store/propertyStore';

type TransactionType = 'income' | 'expense';
type TransactionCategory = 'all' | 'rent' | 'garage' | 'parking' | 'utility' | 'maintenance' | 'other';

// Group transactions by date section
interface TransactionSection {
  title: string;
  data: DbTransaction[];
}

const INCOME_CATEGORIES: { key: TransactionCategory; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'rent', label: 'Rent' },
  { key: 'garage', label: 'Garage' },
  { key: 'parking', label: 'Parking' },
  { key: 'other', label: 'Other' },
];

const EXPENSE_CATEGORIES: { key: TransactionCategory; label: string }[] = [
  { key: 'all', label: 'All' },
  { key: 'utility', label: 'Utility' },
  { key: 'maintenance', label: 'Maintenance' },
  { key: 'other', label: 'Other' },
];

const CATEGORY_LABELS: Record<string, string> = {
  rent: 'Rent',
  garage: 'Garage',
  parking: 'Parking',
  utility: 'Utility',
  maintenance: 'Maintenance',
  other: 'Other',
};

// Monochrome category icons (colour is reserved for amounts).
const CATEGORY_ICONS: Record<string, string> = {
  rent: 'home-outline',
  garage: 'garage',
  parking: 'parking',
  utility: 'flash-outline',
  maintenance: 'wrench-outline',
  other: 'cash',
};

// Bar chart geometry
const BAR_H = 120;
const BAR_LABEL_H = 24;
const BAR_GROUP_MIN_W = 44;

/** YYYY-MM-DD → local Date (new Date('YYYY-MM-DD') is UTC and shows a day early here). */
const parseLocalDate = (value: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value || '');
  return m ? new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3])) : new Date(value);
};
const fmtDay = (value: string) =>
  parseLocalDate(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
/** "$1,700.00" (absolute value; callers add the sign). */
const money = (n: number, cents = true) =>
  `$${Math.abs(Number(n) || 0).toLocaleString('en-US', {
    minimumFractionDigits: cents ? 2 : 0,
    maximumFractionDigits: cents ? 2 : 0,
  })}`;
/** Axis labels: $950, $1.7k, $12k, $1.2M */
const fmtCompact = (v: number) => {
  if (v >= 1_000_000) return `$${(v / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  if (v >= 1000) return `$${(v / 1000).toFixed(v >= 10_000 ? 0 : 1).replace(/\.0$/, '')}k`;
  return `$${Math.round(v)}`;
};

export default function AccountingScreen() {
  const colorScheme = useColorScheme();
  const router = useRouter();
  const insets = useSafeAreaInsets();
  const { user } = useAuth();
  const { properties, getPropertyById, getUnitById } = usePropertyStore();
  // Property managers: the list is grouped by property (dates move onto each row).
  const isManager = user?.role === 'manager';
  const { byId: managedInfo, labelOf } = useManagedProperties(isManager);

  const [transactionType, setTransactionType] = useState<TransactionType>('income');
  const [chartPeriod, setChartPeriod] = useState<1 | 3 | 6 | 'cr'>(6);
  const [customRange, setCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [showCRModal, setShowCRModal] = useState(false);
  const [crDraftStart, setCrDraftStart] = useState('');
  const [crDraftEnd, setCrDraftEnd] = useState('');
  const [showCRStartPicker, setShowCRStartPicker] = useState(false);
  const [showCREndPicker, setShowCREndPicker] = useState(false);

  // Revenue by Property chart period
  const [propPeriod, setPropPeriod] = useState<1 | 3 | 6 | 'cr'>(6);
  const [propCustomRange, setPropCustomRange] = useState<{ start: string; end: string } | null>(null);
  const [showPropCRModal, setShowPropCRModal] = useState(false);
  const [propCrDraftStart, setPropCrDraftStart] = useState('');
  const [propCrDraftEnd, setPropCrDraftEnd] = useState('');
  const [showPropCRStartPicker, setShowPropCRStartPicker] = useState(false);
  const [showPropCREndPicker, setShowPropCREndPicker] = useState(false);

  const [selectedCategory, setSelectedCategory] = useState<TransactionCategory>('all');

  const currentCategories = transactionType === 'income' ? INCOME_CATEGORIES : EXPENSE_CATEGORIES;

  const handleSetTransactionType = useCallback((type: TransactionType) => {
    setTransactionType(type);
    setSelectedCategory('all'); // reset filter when switching income/expense
  }, []);
  const [transactions, setTransactions] = useState<DbTransaction[]>([]);
  const [aggregates, setAggregates] = useState<TransactionAggregates>({ totalIncome: 0, totalExpense: 0, chartData: [] });
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const isDark = colorScheme === 'dark';
  const bgColor = isDark ? '#0B0B0C' : '#F2F2F4';
  const cardBgColor = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondaryTextColor = isDark ? '#9BA1A6' : '#6E7377';
  const primaryColor = isDark ? '#FFFFFF' : '#111315';
  const onPrimaryColor = isDark ? '#0B0B0C' : '#FFFFFF';
  const incomeColor = isDark ? '#34D399' : '#059669';
  const expenseColor = isDark ? '#F87171' : '#DC2626';
  const pendingColor = isDark ? '#FBBF24' : '#B45309';
  const gridColor = isDark ? '#FFFFFF14' : '#0000000F';
  const trackColor = isDark ? '#26282C' : '#F0F0F2';
  const segmentBg = isDark ? '#26282C' : '#E5E5E7';
  const iconBg = isDark ? '#222428' : '#F2F2F4';
  // Load transactions on mount and every time the screen comes into focus.
  // useFocusEffect covers both the initial mount and re-focus after adding a transaction.
  useFocusEffect(
    React.useCallback(() => {
      loadTransactions();
    }, [user])
  );

  // Reload when app returns from background (phone sleep / switching apps)
  useEffect(() => {
    const appStateRef = { current: AppState.currentState };
    const subscription = AppState.addEventListener('change', (nextState: AppStateStatus) => {
      const prev = appStateRef.current;
      appStateRef.current = nextState;
      if ((prev === 'background' || prev === 'inactive') && nextState === 'active') {
        if (user) loadTransactions();
      }
    });
    return () => subscription.remove();
  }, [user]);

  const loadTransactions = async (isRefresh = false) => {
    if (!user) return;
    
    if (isRefresh) {
      setRefreshing(true);
    } else {
      setLoading(true);
    }

    try {
      // Get current month date range
      const now = new Date();
      const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1).toISOString();
      const endOfMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).toISOString();

      const [transactionsData, aggregatesData] = await Promise.all([
        fetchTransactions(user.id),
        getTransactionAggregates(user.id, startOfMonth, endOfMonth),
      ]);

      setTransactions(transactionsData);
      setAggregates(aggregatesData);
    } catch (error) {
      console.error('Error loading transactions:', error);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  };

  // Filter transactions by type and category
  const filteredTransactions = transactions.filter(t => {
    const typeMatch = t.type === transactionType;
    const categoryMatch = selectedCategory === 'all' || t.category === selectedCategory;
    return typeMatch && categoryMatch;
  });

  // Group by date (local calendar days — not UTC)
  const todayISO = toISODateLocal(new Date());
  const yesterdayISO = (() => {
    const d = new Date();
    d.setDate(d.getDate() - 1);
    return toISODateLocal(d);
  })();
  const groupedTransactions = filteredTransactions.reduce((acc, transaction) => {
    const day = (transaction.date || '').slice(0, 10);
    const dateLabel =
      day === todayISO
        ? 'Today'
        : day === yesterdayISO
          ? 'Yesterday'
          : parseLocalDate(day).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    const existing = acc.find(s => s.title === dateLabel);
    if (existing) {
      existing.data.push(transaction);
    } else {
      acc.push({ title: dateLabel, data: [transaction] });
    }
    return acc;
  }, [] as TransactionSection[]);

  // Chip counts for the selected type
  const categoryCounts = useMemo(() => {
    const counts: Record<string, number> = { all: 0 };
    transactions.forEach(t => {
      if (t.type !== transactionType) return;
      counts.all += 1;
      counts[t.category] = (counts[t.category] || 0) + 1;
    });
    return counts;
  }, [transactions, transactionType]);

  // This-month summary (totals come from getTransactionAggregates: paid only)
  const monthLabel = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  const monthNet = aggregates.totalIncome - aggregates.totalExpense;
  const monthPendingIncome = useMemo(() => {
    const prefix = toISODateLocal(new Date()).slice(0, 7);
    return transactions
      .filter(t => t.type === 'income' && t.status !== 'paid' && (t.date || '').startsWith(prefix))
      .reduce((sum, t) => sum + (Number(t.amount) || 0), 0);
  }, [transactions]);

  // Income vs Expense chart data for selected period (1M, 3M, 6M or custom range)
  const chartData = useMemo(() => {
    const months: { label: string; start: string; end: string }[] = [];
    if (chartPeriod === 'cr') {
      if (!customRange) return [];
      // iterate from the 1st of each month so day-31 starts can't skip months
      // and the end month is always included
      const d = new Date(customRange.start + 'T00:00:00');
      d.setDate(1);
      const endD = new Date(customRange.end + 'T00:00:00');
      endD.setDate(1);
      while (d <= endD) {
        const monthStart = toISODateLocal(new Date(d.getFullYear(), d.getMonth(), 1));
        const monthEnd = toISODateLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        // clamp partial first/last months to the selected range
        const start = monthStart < customRange.start ? customRange.start : monthStart;
        const end = monthEnd > customRange.end ? customRange.end : monthEnd;
        months.push({ label: d.toLocaleDateString('en-US', { month: 'short' }), start, end });
        d.setMonth(d.getMonth() + 1);
      }
    } else {
      // Start from the 1st so day-31 dates can't skip a month
      const now = new Date();
      const d = new Date(now.getFullYear(), now.getMonth() - (chartPeriod - 1), 1);
      for (let i = 0; i < chartPeriod; i++) {
        const start = toISODateLocal(new Date(d.getFullYear(), d.getMonth(), 1));
        const end = toISODateLocal(new Date(d.getFullYear(), d.getMonth() + 1, 0));
        months.push({ label: d.toLocaleDateString('en-US', { month: 'short' }), start, end });
        d.setMonth(d.getMonth() + 1);
      }
    }
    return months.map(({ label, start, end }) => {
      const bucket = transactions.filter(t => t.date >= start && t.date <= end);
      const income = bucket.filter(t => t.type === 'income' && t.status !== 'pending').reduce((s, t) => s + t.amount, 0);
      const expense = bucket.filter(t => t.type === 'expense' && t.status !== 'pending').reduce((s, t) => s + t.amount, 0);
      return { month: label, income, expense };
    });
  }, [transactions, chartPeriod, customRange]);

  // Per-property income breakdown (filtered by propPeriod)
  const propertyRevenue = useMemo(() => {
    const today = new Date();
    let startStr: string;
    let endStr: string;
    if (propPeriod === 'cr') {
      if (!propCustomRange) { startStr = ''; endStr = ''; }
      else { startStr = propCustomRange.start; endStr = propCustomRange.end; }
    } else {
      const s = new Date(today.getFullYear(), today.getMonth() - (propPeriod - 1), 1);
      startStr = toISODateLocal(s);
      endStr = toISODateLocal(new Date(today.getFullYear(), today.getMonth() + 1, 0));
    }

    const map: Record<string, { id: string; name: string; income: number; expense: number }> = {};
    transactions
      .filter(t => {
        if (t.status === 'pending' || !t.property_id) return false;
        if (startStr && endStr) return t.date >= startStr && t.date <= endStr;
        return true;
      })
      .forEach(t => {
        const pid = t.property_id!;
        if (!map[pid]) {
          const prop = properties.find(p => p.id === pid);
          map[pid] = { id: pid, name: prop?.name || prop?.address1 || 'Unknown Property', income: 0, expense: 0 };
        }
        if (t.type === 'income') map[pid].income += t.amount;
        else map[pid].expense += t.amount;
      });
    return Object.values(map).sort((a, b) => b.income - a.income);
  }, [transactions, properties, propPeriod, propCustomRange]);

  // Full property/unit/subunit address for a transaction, resolved from its
  // own property_id/unit_id/subunit_id — not from a linked tenant's fields,
  // so it's correct even for transactions with no tenant attached.
  const getTransactionAddress = (transaction: DbTransaction): string | null => {
    if (!transaction.property_id) return null;
    const property = getPropertyById(transaction.property_id);
    if (!property) return null;
    const unit = transaction.unit_id ? getUnitById(transaction.unit_id) : undefined;
    const subUnit = transaction.subunit_id
      ? unit?.subUnits?.find(su => su.id === transaction.subunit_id)
      : undefined;
    return getFullAddressWithUnit(property, unit?.name, subUnit?.name);
  };

  const periodLabel = (p: 1 | 3 | 6 | 'cr', range: { start: string; end: string } | null) =>
    p === 'cr'
      ? range
        ? `${fmtDay(range.start)} – ${fmtDay(range.end)}`
        : 'Pick a date range'
      : p === 1
        ? 'This month'
        : `Last ${p} months`;

  const openChartCustomRange = () => {
    setChartPeriod('cr');
    setCrDraftStart(customRange?.start ?? '');
    setCrDraftEnd(customRange?.end ?? '');
    setShowCRModal(true);
  };

  const openPropCustomRange = () => {
    setPropPeriod('cr');
    setPropCrDraftStart(propCustomRange?.start ?? '');
    setPropCrDraftEnd(propCustomRange?.end ?? '');
    setShowPropCRModal(true);
  };

  // 1M / 3M / 6M / custom-range control shared by both chart cards (render function, not a component).
  const renderPeriodToggle = (
    value: 1 | 3 | 6 | 'cr',
    onPick: (p: 1 | 3 | 6) => void,
    onCustom: () => void,
    label: string
  ) => (
    <View style={[styles.periodToggle, { backgroundColor: segmentBg }]}>
      {([1, 3, 6] as const).map(p => {
        const active = value === p;
        return (
          <TouchableOpacity
            key={p}
            style={[styles.periodBtn, active && { backgroundColor: primaryColor }]}
            onPress={() => onPick(p)}
            hitSlop={{ top: 6, bottom: 6 }}
            accessibilityRole="button"
            accessibilityLabel={`${label}: ${p === 1 ? 'this month' : `last ${p} months`}`}
            accessibilityState={{ selected: active }}
          >
            <ThemedText style={[styles.periodBtnText, { color: active ? onPrimaryColor : secondaryTextColor }]}>
              {p}M
            </ThemedText>
          </TouchableOpacity>
        );
      })}
      <TouchableOpacity
        style={[styles.periodBtn, value === 'cr' && { backgroundColor: primaryColor }]}
        onPress={onCustom}
        hitSlop={{ top: 6, bottom: 6 }}
        accessibilityRole="button"
        accessibilityLabel={`${label}: custom date range`}
        accessibilityState={{ selected: value === 'cr' }}
      >
        <MaterialCommunityIcons
          name="calendar-range"
          size={15}
          color={value === 'cr' ? onPrimaryColor : secondaryTextColor}
        />
      </TouchableOpacity>
    </View>
  );

  const renderTransaction = (transaction: DbTransaction, isFirst: boolean, showDate = false) => {
    const isPaid = transaction.status === 'paid';
    const isIncome = transaction.type === 'income';
    const categoryLabel =
      CATEGORY_LABELS[transaction.category] ||
      transaction.category.charAt(0).toUpperCase() + transaction.category.slice(1);
    const title = transaction.description || `${categoryLabel} payment`;
    const address = getTransactionAddress(transaction);
    const statusLabel = transaction.status.charAt(0).toUpperCase() + transaction.status.slice(1);
    const amountText = `${isIncome ? '+' : '−'}${money(transaction.amount)}`;

    return (
      <TouchableOpacity
        key={transaction.id}
        style={[styles.txRow, !isFirst && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
        onPress={() => router.push(`/transaction-detail?id=${transaction.id}`)}
        accessibilityRole="button"
        accessibilityLabel={`${title}, ${amountText}, ${statusLabel}`}
      >
        <View style={[styles.txIcon, { backgroundColor: iconBg }]}>
          <MaterialCommunityIcons
            name={(CATEGORY_ICONS[transaction.category] || 'cash') as any}
            size={20}
            color={textColor}
          />
        </View>
        <View style={styles.txBody}>
          <ThemedText style={[styles.txTitle, { color: textColor }]} numberOfLines={1}>
            {title}
          </ThemedText>
          <ThemedText style={[styles.txMeta, { color: secondaryTextColor }]} numberOfLines={1}>
            {[showDate && transaction.date ? fmtDay(transaction.date) : null, categoryLabel, transaction.service_type]
              .filter(Boolean)
              .join(' · ')}
          </ThemedText>
          {!!address && (
            <ThemedText style={[styles.txMeta, { color: secondaryTextColor }]} numberOfLines={1}>
              {address}
            </ThemedText>
          )}
        </View>
        <View style={styles.txRight}>
          <ThemedText
            style={[
              styles.txAmount,
              { color: !isPaid ? secondaryTextColor : isIncome ? incomeColor : textColor },
            ]}
          >
            {amountText}
          </ThemedText>
          {!isPaid && (
            <ThemedText style={[styles.txStatus, { color: pendingColor }]}>{statusLabel}</ThemedText>
          )}
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <ThemedView style={[styles.container, { backgroundColor: bgColor }]}>
      {/* Header */}
      <View style={[styles.header, { paddingTop: insets.top + 4, borderBottomColor: borderColor }]}>
        <TouchableOpacity
          style={styles.headerIconBtn}
          onPress={() => router.back()}
          accessibilityRole="button"
          accessibilityLabel="Go back"
        >
          <MaterialCommunityIcons name="arrow-left" size={24} color={textColor} />
        </TouchableOpacity>
        <ThemedText style={[styles.headerTitle, { color: textColor }]}>Accounting</ThemedText>
        <View style={styles.headerIconBtn} />
      </View>

      <ScrollView
        style={styles.scrollView}
        contentContainerStyle={[styles.scrollContent, { paddingBottom: insets.bottom + 104 }]}
        showsVerticalScrollIndicator={false}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={() => loadTransactions(true)} tintColor={primaryColor} />
        }
      >
        {/* ── Rent tenants reported paying, waiting for approval (hidden when none) ── */}
        <RentPaymentsToVerify onReviewed={() => loadTransactions(true)} />

        {/* ── This month summary ─────────────────────────────── */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <ThemedText style={[styles.overline, { color: secondaryTextColor }]}>{monthLabel}</ThemedText>
          {loading ? (
            <View style={styles.summaryLoading}>
              <ActivityIndicator color={primaryColor} />
            </View>
          ) : (
            <>
              <ThemedText style={[styles.netLabel, { color: secondaryTextColor }]}>Net this month</ThemedText>
              <ThemedText
                style={[styles.netAmount, { color: monthNet < 0 ? expenseColor : textColor }]}
                numberOfLines={1}
                adjustsFontSizeToFit
              >
                {monthNet < 0 ? '−' : ''}
                {money(monthNet)}
              </ThemedText>
              <View style={[styles.summaryStats, { borderTopColor: borderColor }]}>
                <View style={styles.summaryStat}>
                  <View style={styles.summaryStatLabelRow}>
                    <View style={[styles.dot, { backgroundColor: incomeColor }]} />
                    <ThemedText style={[styles.summaryStatLabel, { color: secondaryTextColor }]}>Income</ThemedText>
                  </View>
                  <ThemedText style={[styles.summaryStatValue, { color: textColor }]} numberOfLines={1}>
                    {money(aggregates.totalIncome)}
                  </ThemedText>
                </View>
                <View style={[styles.summaryDivider, { backgroundColor: borderColor }]} />
                <View style={styles.summaryStat}>
                  <View style={styles.summaryStatLabelRow}>
                    <View style={[styles.dot, { backgroundColor: expenseColor }]} />
                    <ThemedText style={[styles.summaryStatLabel, { color: secondaryTextColor }]}>Expenses</ThemedText>
                  </View>
                  <ThemedText style={[styles.summaryStatValue, { color: textColor }]} numberOfLines={1}>
                    {money(aggregates.totalExpense)}
                  </ThemedText>
                </View>
              </View>
              <ThemedText style={[styles.summaryNote, { color: secondaryTextColor }]}>
                Paid transactions only
                {monthPendingIncome > 0 ? ` · ${money(monthPendingIncome)} income pending` : ''}
              </ThemedText>
            </>
          )}
        </View>

        {/* ── Income vs Expense ──────────────────────────────── */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={styles.cardHeader}>
            <View style={styles.cardHeaderText}>
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>Income vs Expense</ThemedText>
              <ThemedText style={[styles.cardSubtitle, { color: secondaryTextColor }]} numberOfLines={1}>
                {periodLabel(chartPeriod, customRange)}
              </ThemedText>
            </View>
            {renderPeriodToggle(chartPeriod, setChartPeriod, openChartCustomRange, 'Income vs expense')}
          </View>

          {chartData.every(d => d.income === 0 && d.expense === 0) ? (
            <View style={styles.chartEmpty}>
              {loading ? (
                <ActivityIndicator color={primaryColor} />
              ) : (
                <>
                  <MaterialCommunityIcons name="chart-bar" size={28} color={secondaryTextColor} />
                  <ThemedText style={[styles.chartEmptyText, { color: secondaryTextColor }]}>
                    No paid transactions in this period
                  </ThemedText>
                </>
              )}
            </View>
          ) : (
            (() => {
              const maxVal = Math.max(...chartData.flatMap(d => [d.income, d.expense]), 1);
              return (
                <View style={styles.chartRow}>
                  <View style={[styles.yAxis, { height: BAR_H + BAR_LABEL_H }]}>
                    <ThemedText style={[styles.yAxisLabel, { color: secondaryTextColor }]}>{fmtCompact(maxVal)}</ThemedText>
                    <ThemedText style={[styles.yAxisLabel, { color: secondaryTextColor }]}>{fmtCompact(maxVal / 2)}</ThemedText>
                    <ThemedText style={[styles.yAxisLabel, { color: secondaryTextColor }]}>$0</ThemedText>
                  </View>
                  <ScrollView
                    horizontal
                    showsHorizontalScrollIndicator={false}
                    style={styles.chartScroll}
                    contentContainerStyle={styles.chartScrollContent}
                  >
                    <View
                      style={[
                        styles.barChart,
                        { minWidth: chartData.length * BAR_GROUP_MIN_W, height: BAR_H + BAR_LABEL_H },
                      ]}
                    >
                      {[1, 0.5, 0].map(frac => (
                        <View
                          key={frac}
                          style={[styles.guideLine, { bottom: BAR_LABEL_H + frac * BAR_H, borderColor: gridColor }]}
                        />
                      ))}
                      {chartData.map((d, i) => (
                        <View
                          key={i}
                          style={styles.barGroup}
                          accessible
                          accessibilityLabel={`${d.month}: income ${money(d.income, false)}, expense ${money(d.expense, false)}`}
                        >
                          <View style={[styles.barsRow, { height: BAR_H }]}>
                            <View
                              style={[styles.bar, { height: Math.max((d.income / maxVal) * BAR_H, 2), backgroundColor: incomeColor }]}
                            />
                            <View
                              style={[styles.bar, { height: Math.max((d.expense / maxVal) * BAR_H, 2), backgroundColor: expenseColor }]}
                            />
                          </View>
                          <ThemedText style={[styles.barLabel, { color: secondaryTextColor }]}>{d.month}</ThemedText>
                        </View>
                      ))}
                    </View>
                  </ScrollView>
                </View>
              );
            })()
          )}

          <View style={styles.legend}>
            <View style={styles.legendItem}>
              <View style={[styles.dot, { backgroundColor: incomeColor }]} />
              <ThemedText style={[styles.legendLabel, { color: secondaryTextColor }]}>Income</ThemedText>
            </View>
            <View style={styles.legendItem}>
              <View style={[styles.dot, { backgroundColor: expenseColor }]} />
              <ThemedText style={[styles.legendLabel, { color: secondaryTextColor }]}>Expense</ThemedText>
            </View>
          </View>
        </View>

        {/* ── Revenue by Property ────────────────────────────── */}
        <View style={[styles.card, { backgroundColor: cardBgColor, borderColor }]}>
          <View style={styles.cardHeader}>
            <View style={styles.cardHeaderText}>
              <ThemedText style={[styles.cardTitle, { color: textColor }]}>Revenue by Property</ThemedText>
              <ThemedText style={[styles.cardSubtitle, { color: secondaryTextColor }]} numberOfLines={1}>
                {periodLabel(propPeriod, propCustomRange)}
              </ThemedText>
            </View>
            {renderPeriodToggle(propPeriod, setPropPeriod, openPropCustomRange, 'Revenue by property')}
          </View>

          {propertyRevenue.length === 0 ? (
            <View style={styles.chartEmpty}>
              {loading ? (
                <ActivityIndicator color={primaryColor} />
              ) : (
                <>
                  <MaterialCommunityIcons name="home-city-outline" size={28} color={secondaryTextColor} />
                  <ThemedText style={[styles.chartEmptyText, { color: secondaryTextColor }]}>
                    No paid transactions in this period
                  </ThemedText>
                </>
              )}
            </View>
          ) : (
            (() => {
              // Scale both bars against the largest income OR expense so neither can overflow.
              const maxP = Math.max(...propertyRevenue.flatMap(r => [r.income, r.expense]), 1);
              const pct = (v: number) => `${Math.min(100, Math.max(0, (v / maxP) * 100))}%` as `${number}%`;
              return propertyRevenue.map((p, idx) => {
                const net = p.income - p.expense;
                return (
                  <View
                    key={p.id}
                    style={[
                      styles.propRow,
                      idx > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor },
                    ]}
                    accessible
                    accessibilityLabel={`${p.name}: income ${money(p.income, false)}, expenses ${money(p.expense, false)}, net ${net < 0 ? 'minus ' : ''}${money(net, false)}`}
                  >
                    <View style={styles.propHead}>
                      <ThemedText style={[styles.propName, { color: textColor }]} numberOfLines={1}>
                        {p.name}
                      </ThemedText>
                      <ThemedText style={[styles.propNet, { color: net < 0 ? expenseColor : textColor }]}>
                        {net < 0 ? '−' : ''}
                        {money(net, false)}
                      </ThemedText>
                    </View>
                    <View style={styles.propLine}>
                      <View style={[styles.propTrack, { backgroundColor: trackColor }]}>
                        <View style={[styles.propFill, { width: pct(p.income), backgroundColor: incomeColor }]} />
                      </View>
                      <ThemedText style={[styles.propAmount, { color: secondaryTextColor }]} numberOfLines={1}>
                        In {money(p.income, false)}
                      </ThemedText>
                    </View>
                    <View style={styles.propLine}>
                      <View style={[styles.propTrack, { backgroundColor: trackColor }]}>
                        <View style={[styles.propFill, { width: pct(p.expense), backgroundColor: expenseColor }]} />
                      </View>
                      <ThemedText style={[styles.propAmount, { color: secondaryTextColor }]} numberOfLines={1}>
                        Out {money(p.expense, false)}
                      </ThemedText>
                    </View>
                  </View>
                );
              });
            })()
          )}
        </View>

        {/* ── Transactions ───────────────────────────────────── */}
        <ThemedText style={[styles.sectionHeading, { color: textColor }]}>Transactions</ThemedText>

        <View style={[styles.segment, { backgroundColor: segmentBg }]}>
          {(['income', 'expense'] as const).map(type => {
            const active = transactionType === type;
            return (
              <TouchableOpacity
                key={type}
                style={[styles.segmentBtn, active && [styles.segmentBtnActive, { backgroundColor: cardBgColor }]]}
                onPress={() => handleSetTransactionType(type)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
              >
                <ThemedText
                  style={[
                    styles.segmentText,
                    { color: active ? textColor : secondaryTextColor, fontWeight: active ? '700' : '500' },
                  ]}
                >
                  {type === 'income' ? 'Income' : 'Expenses'}
                </ThemedText>
              </TouchableOpacity>
            );
          })}
        </View>

        <ScrollView
          key={transactionType}
          horizontal
          showsHorizontalScrollIndicator={false}
          style={styles.chipsScroll}
          contentContainerStyle={styles.chips}
        >
          {currentCategories.map(cat => {
            const active = selectedCategory === cat.key;
            const count = categoryCounts[cat.key] || 0;
            return (
              <TouchableOpacity
                key={cat.key}
                style={[
                  styles.chip,
                  active
                    ? { backgroundColor: primaryColor, borderColor: primaryColor }
                    : { backgroundColor: cardBgColor, borderColor },
                ]}
                onPress={() => setSelectedCategory(cat.key)}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                accessibilityLabel={`${cat.label}, ${count}`}
              >
                <ThemedText style={[styles.chipText, { color: active ? onPrimaryColor : textColor }]}>
                  {cat.label}
                </ThemedText>
                <ThemedText style={[styles.chipCount, { color: active ? onPrimaryColor : secondaryTextColor }]}>
                  {count}
                </ThemedText>
              </TouchableOpacity>
            );
          })}
        </ScrollView>

        {loading ? (
          <View style={styles.emptyState}>
            <ActivityIndicator color={primaryColor} />
          </View>
        ) : groupedTransactions.length === 0 ? (
          <View style={[styles.emptyState, styles.emptyCard, { backgroundColor: cardBgColor, borderColor }]}>
            <MaterialCommunityIcons name="receipt-text-outline" size={32} color={secondaryTextColor} />
            <ThemedText style={[styles.emptyTitle, { color: textColor }]}>
              {selectedCategory === 'all'
                ? `No ${transactionType === 'income' ? 'income' : 'expenses'} yet`
                : `No ${(currentCategories.find(c => c.key === selectedCategory)?.label || '').toLowerCase()} ${
                    transactionType === 'income' ? 'income' : 'expenses'
                  }`}
            </ThemedText>
            {transactions.length === 0 && (
              <TouchableOpacity
                style={[styles.emptyButton, { backgroundColor: primaryColor }]}
                onPress={() => router.push('/add-transaction')}
                accessibilityRole="button"
              >
                <MaterialCommunityIcons name="plus" size={18} color={onPrimaryColor} />
                <ThemedText style={[styles.emptyButtonText, { color: onPrimaryColor }]}>Add transaction</ThemedText>
              </TouchableOpacity>
            )}
          </View>
        ) : isManager ? (
          groupByProperty(filteredTransactions, (t) => t.property_id, labelOf).map((group, index) => {
            const landlordName = group.propertyId ? managedInfo[group.propertyId]?.landlordName : null;
            return (
              <View key={group.propertyId ?? 'other'} style={styles.group}>
                <PropertyGroupHeader
                  title={group.label}
                  subtitle={landlordName ? `Landlord: ${landlordName}` : null}
                  count={group.items.length}
                  countNoun={group.items.length === 1 ? 'transaction' : 'transactions'}
                  first={index === 0}
                  isOther={!group.propertyId}
                  style={styles.propertyGroupHeader}
                />
                <View style={[styles.groupCard, { backgroundColor: cardBgColor, borderColor }]}>
                  {group.items.map((t, i) => renderTransaction(t, i === 0, true))}
                </View>
              </View>
            );
          })
        ) : (
          groupedTransactions.map(section => (
            <View key={section.title} style={styles.group}>
              <ThemedText style={[styles.groupTitle, { color: secondaryTextColor }]}>{section.title}</ThemedText>
              <View style={[styles.groupCard, { backgroundColor: cardBgColor, borderColor }]}>
                {section.data.map((t, i) => renderTransaction(t, i === 0))}
              </View>
            </View>
          ))
        )}
      </ScrollView>

      {/* Floating Action Button */}
      <TouchableOpacity
        style={[styles.fab, { backgroundColor: primaryColor, bottom: insets.bottom + 16 }]}
        onPress={() => router.push('/add-transaction')}
        accessibilityRole="button"
        accessibilityLabel="Add transaction"
      >
        <MaterialCommunityIcons name="plus" size={28} color={onPrimaryColor} />
      </TouchableOpacity>

      {/* Custom Range modal */}
      <Modal
        visible={showCRModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowCRModal(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setShowCRModal(false)} />
          <View style={{ backgroundColor: cardBgColor, padding: 20, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <ThemedText style={{ fontSize: 17, fontWeight: '700', color: textColor, marginBottom: 16 }}>
              Custom Date Range
            </ThemedText>

            <TouchableOpacity
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 10, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowCRStartPicker(true); setShowCREndPicker(false); }}
            >
              <ThemedText style={{ color: crDraftStart ? textColor : secondaryTextColor }}>
                {crDraftStart ? fmtShortDate(crDraftStart) : 'Start Date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showCRStartPicker}
              value={crDraftStart}
              onConfirm={(date) => {
                setCrDraftStart(toISODateLocal(date));
                setShowCRStartPicker(false);
              }}
              onCancel={() => setShowCRStartPicker(false)}
              title="Start Date"
            />

            <TouchableOpacity
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 20, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowCREndPicker(true); setShowCRStartPicker(false); }}
            >
              <ThemedText style={{ color: crDraftEnd ? textColor : secondaryTextColor }}>
                {crDraftEnd ? fmtShortDate(crDraftEnd) : 'End Date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showCREndPicker}
              value={crDraftEnd}
              onConfirm={(date) => {
                setCrDraftEnd(toISODateLocal(date));
                setShowCREndPicker(false);
              }}
              onCancel={() => setShowCREndPicker(false)}
              title="End Date"
            />

            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, borderWidth: 1, borderColor, alignItems: 'center' }}
                onPress={() => setShowCRModal(false)}
              >
                <ThemedText style={{ color: textColor }}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: primaryColor, alignItems: 'center' }}
                onPress={() => {
                  if (!crDraftStart || !crDraftEnd) {
                    Alert.alert('Select both start and end dates');
                    return;
                  }
                  if (crDraftStart > crDraftEnd) {
                    Alert.alert('End date must be after start date');
                    return;
                  }
                  setCustomRange({ start: crDraftStart, end: crDraftEnd });
                  setShowCRModal(false);
                }}
              >
                <ThemedText style={{ color: onPrimaryColor, fontWeight: '700' }}>Apply</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>

      {/* Property Revenue Custom Range modal */}
      <Modal
        visible={showPropCRModal}
        transparent
        animationType="slide"
        onRequestClose={() => setShowPropCRModal(false)}
      >
        <View style={{ flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' }}>
          <TouchableOpacity style={{ flex: 1 }} activeOpacity={1} onPress={() => setShowPropCRModal(false)} />
          <View style={{ backgroundColor: cardBgColor, padding: 20, borderTopLeftRadius: 20, borderTopRightRadius: 20 }}>
            <ThemedText style={{ fontSize: 17, fontWeight: '700', color: textColor, marginBottom: 16 }}>
              Custom Date Range
            </ThemedText>

            <TouchableOpacity
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 10, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowPropCRStartPicker(true); setShowPropCREndPicker(false); }}
            >
              <ThemedText style={{ color: propCrDraftStart ? textColor : secondaryTextColor }}>
                {propCrDraftStart ? fmtShortDate(propCrDraftStart) : 'Start Date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showPropCRStartPicker}
              value={propCrDraftStart}
              onConfirm={(date) => {
                setPropCrDraftStart(toISODateLocal(date));
                setShowPropCRStartPicker(false);
              }}
              onCancel={() => setShowPropCRStartPicker(false)}
              title="Start Date"
            />

            <TouchableOpacity
              style={{ padding: 12, borderRadius: 10, borderWidth: 1, borderColor, marginBottom: 20, backgroundColor: isDark ? '#141517' : '#F7F7F8' }}
              onPress={() => { setShowPropCREndPicker(true); setShowPropCRStartPicker(false); }}
            >
              <ThemedText style={{ color: propCrDraftEnd ? textColor : secondaryTextColor }}>
                {propCrDraftEnd ? fmtShortDate(propCrDraftEnd) : 'End Date'}
              </ThemedText>
            </TouchableOpacity>
            <AppDatePicker
              visible={showPropCREndPicker}
              value={propCrDraftEnd}
              onConfirm={(date) => {
                setPropCrDraftEnd(toISODateLocal(date));
                setShowPropCREndPicker(false);
              }}
              onCancel={() => setShowPropCREndPicker(false)}
              title="End Date"
            />

            <View style={{ flexDirection: 'row', gap: 12 }}>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, borderWidth: 1, borderColor, alignItems: 'center' }}
                onPress={() => setShowPropCRModal(false)}
              >
                <ThemedText style={{ color: textColor }}>Cancel</ThemedText>
              </TouchableOpacity>
              <TouchableOpacity
                style={{ flex: 1, padding: 14, borderRadius: 10, backgroundColor: primaryColor, alignItems: 'center' }}
                onPress={() => {
                  if (!propCrDraftStart || !propCrDraftEnd) {
                    Alert.alert('Select both start and end dates');
                    return;
                  }
                  if (propCrDraftStart > propCrDraftEnd) {
                    Alert.alert('End date must be after start date');
                    return;
                  }
                  setPropCustomRange({ start: propCrDraftStart, end: propCrDraftEnd });
                  setShowPropCRModal(false);
                }}
              >
                <ThemedText style={{ color: onPrimaryColor, fontWeight: '700' }}>Apply</ThemedText>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      </Modal>
    </ThemedView>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 6,
    paddingBottom: 6,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerIconBtn: {
    width: 44,
    height: 44,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerTitle: {
    flex: 1,
    fontSize: 18,
    fontWeight: '700',
    textAlign: 'center',
  },
  scrollView: {
    flex: 1,
  },
  scrollContent: {
    paddingHorizontal: 16,
    paddingTop: 16,
  },

  // Cards
  card: {
    borderRadius: 16,
    borderWidth: 1,
    padding: 16,
    marginBottom: 12,
  },
  cardHeader: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    justifyContent: 'space-between',
    gap: 12,
    marginBottom: 16,
  },
  cardHeaderText: {
    flex: 1,
    minWidth: 0,
  },
  cardTitle: {
    fontSize: 16,
    lineHeight: 22,
    fontWeight: '700',
  },
  cardSubtitle: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 2,
  },

  // Summary
  overline: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  summaryLoading: {
    paddingVertical: 32,
    alignItems: 'center',
  },
  netLabel: {
    fontSize: 14,
    lineHeight: 20,
    marginTop: 10,
  },
  netAmount: {
    fontSize: 34,
    lineHeight: 42,
    fontWeight: '800',
    letterSpacing: -0.5,
  },
  summaryStats: {
    flexDirection: 'row',
    borderTopWidth: StyleSheet.hairlineWidth,
    marginTop: 14,
    paddingTop: 14,
  },
  summaryStat: {
    flex: 1,
    gap: 4,
  },
  summaryStatLabelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  summaryStatLabel: {
    fontSize: 13,
    lineHeight: 18,
  },
  summaryStatValue: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
  },
  summaryDivider: {
    width: StyleSheet.hairlineWidth,
    marginHorizontal: 16,
  },
  summaryNote: {
    fontSize: 12,
    lineHeight: 16,
    marginTop: 12,
  },
  dot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },

  // Period toggle (1M / 3M / 6M / custom)
  periodToggle: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 3,
    gap: 2,
  },
  periodBtn: {
    minWidth: 34,
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 8,
    alignItems: 'center',
    justifyContent: 'center',
  },
  periodBtnText: {
    fontSize: 12,
    fontWeight: '700',
  },

  // Bar chart
  chartEmpty: {
    height: 120,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  chartEmptyText: {
    fontSize: 13,
  },
  chartRow: {
    flexDirection: 'row',
  },
  yAxis: {
    width: 40,
    justifyContent: 'space-between',
    alignItems: 'flex-end',
    paddingRight: 6,
    // Labels are 12px tall: shift up half a label so each one centres on its grid line.
    paddingBottom: BAR_LABEL_H - 12,
    marginTop: -6,
  },
  yAxisLabel: {
    fontSize: 10,
    lineHeight: 12,
  },
  chartScroll: {
    flex: 1,
  },
  chartScrollContent: {
    flexGrow: 1,
  },
  barChart: {
    flexGrow: 1,
    flexDirection: 'row',
    alignItems: 'flex-end',
  },
  guideLine: {
    position: 'absolute',
    left: 0,
    right: 0,
    borderTopWidth: 1,
  },
  barGroup: {
    flex: 1,
    alignItems: 'center',
  },
  barsRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    justifyContent: 'center',
    gap: 3,
    width: '64%',
    maxWidth: 36,
  },
  bar: {
    flex: 1,
    borderTopLeftRadius: 3,
    borderTopRightRadius: 3,
  },
  barLabel: {
    fontSize: 11,
    lineHeight: 16,
    marginTop: BAR_LABEL_H - 16,
  },
  legend: {
    flexDirection: 'row',
    gap: 16,
    marginTop: 12,
  },
  legendItem: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  legendLabel: {
    fontSize: 12,
    lineHeight: 16,
  },

  // Revenue by property
  propRow: {
    paddingVertical: 12,
    gap: 6,
  },
  propHead: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    marginBottom: 2,
  },
  propName: {
    flex: 1,
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '600',
  },
  propNet: {
    fontSize: 14,
    lineHeight: 20,
    fontWeight: '700',
  },
  propLine: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  propTrack: {
    flex: 1,
    height: 6,
    borderRadius: 3,
    overflow: 'hidden',
  },
  propFill: {
    height: '100%',
    borderRadius: 3,
  },
  propAmount: {
    width: 92,
    fontSize: 12,
    lineHeight: 16,
    textAlign: 'right',
  },

  // Transactions
  sectionHeading: {
    fontSize: 18,
    lineHeight: 24,
    fontWeight: '700',
    marginTop: 12,
    marginBottom: 12,
  },
  segment: {
    flexDirection: 'row',
    borderRadius: 10,
    padding: 3,
    height: 44,
  },
  segmentBtn: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 8,
  },
  segmentBtnActive: {
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 1 },
    shadowOpacity: 0.08,
    shadowRadius: 2,
    elevation: 1,
  },
  segmentText: {
    fontSize: 14,
  },
  chipsScroll: {
    marginHorizontal: -16,
    marginTop: 12,
  },
  chips: {
    paddingHorizontal: 16,
    gap: 8,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 18,
    borderWidth: 1,
  },
  chipText: {
    fontSize: 14,
    fontWeight: '600',
  },
  chipCount: {
    fontSize: 13,
    fontWeight: '500',
  },
  group: {
    marginTop: 16,
  },
  // Inside `group`, which already adds the space above.
  propertyGroupHeader: {
    marginTop: 0,
  },
  groupTitle: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '700',
    textTransform: 'uppercase',
    letterSpacing: 0.5,
    marginBottom: 8,
    marginLeft: 4,
  },
  groupCard: {
    borderRadius: 16,
    borderWidth: 1,
    paddingHorizontal: 14,
  },
  txRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
    minHeight: 64,
    paddingVertical: 12,
  },
  txIcon: {
    width: 40,
    height: 40,
    borderRadius: 12,
    alignItems: 'center',
    justifyContent: 'center',
  },
  txBody: {
    flex: 1,
    minWidth: 0,
  },
  txTitle: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '600',
  },
  txMeta: {
    fontSize: 13,
    lineHeight: 18,
    marginTop: 1,
  },
  txRight: {
    alignItems: 'flex-end',
    flexShrink: 0,
  },
  txAmount: {
    fontSize: 15,
    lineHeight: 20,
    fontWeight: '700',
  },
  txStatus: {
    fontSize: 12,
    lineHeight: 16,
    fontWeight: '600',
    marginTop: 2,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 32,
    gap: 10,
  },
  emptyCard: {
    marginTop: 16,
    borderRadius: 16,
    borderWidth: 1,
  },
  emptyTitle: {
    fontSize: 15,
    fontWeight: '600',
  },
  emptyButton: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    minHeight: 44,
    paddingHorizontal: 18,
    borderRadius: 12,
    marginTop: 4,
  },
  emptyButtonText: {
    fontSize: 15,
    fontWeight: '700',
  },
  fab: {
    position: 'absolute',
    right: 20,
    width: 56,
    height: 56,
    borderRadius: 28,
    alignItems: 'center',
    justifyContent: 'center',
    elevation: 4,
    shadowColor: '#000',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.25,
    shadowRadius: 4,
  },
});
