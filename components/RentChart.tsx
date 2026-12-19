import React from 'react';
import { StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Circle, Svg } from 'react-native-svg';

interface RentChartProps {
  /** Rent money received in the period. */
  received: number;
  /** Rent owed for the period (active leases). */
  due: number;
  /** Part of `due` that's settled — the green arc. */
  covered: number;
  /** Part of `due` still unpaid — turns the rest of the ring red. */
  overdue: number;
}

const RentChart: React.FC<RentChartProps> = ({ received, due, covered, overdue }) => {
  const colorScheme = useColorScheme();
  const isDark = colorScheme === 'dark';

  const hasDue = due > 0;
  // Nothing owed this period → plain grey ring, no "of $0".
  const paidPercent = hasDue ? Math.min((covered / due) * 100, 100) : 0;

  const greenColor = '#34C759';
  const redColor = '#FF3B30';
  const trackColor = isDark ? '#26282C' : '#E5E5E7';

  const formatCurrency = (n: number) =>
    n.toLocaleString('en-US', { maximumFractionDigits: 0 });

  const bigAmount = hasDue ? covered : received;
  const caption = hasDue ? `of $${formatCurrency(due)}` : 'No rent due';
  const a11yLabel = hasDue
    ? `$${formatCurrency(covered)} of $${formatCurrency(due)} rent paid${overdue > 0 ? `, $${formatCurrency(overdue)} overdue` : ''}`
    : `No rent due${received > 0 ? `, $${formatCurrency(received)} received` : ''}`;

  return (
    <View style={styles.chartContainer} accessible accessibilityLabel={a11yLabel}>
      <View style={styles.chartWrapper}>
        <Svg width={160} height={160} viewBox="0 0 36 36" style={styles.svg}>
          {/* Track (full circle — overdue / grey) */}
          <Circle
            cx="18" cy="18" r="15.9154943092"
            stroke={hasDue && overdue > 0 ? redColor : trackColor}
            strokeWidth="3.5"
            fill="transparent"
          />
          {/* Paid segment (green) */}
          {paidPercent > 0 && (
            <Circle
              cx="18" cy="18" r="15.9154943092"
              stroke={greenColor}
              strokeWidth="3.5"
              fill="transparent"
              strokeDasharray={`${paidPercent}, 100`}
              strokeDashoffset="0"
            />
          )}
        </Svg>

        <View style={styles.centerTextContainer}>
          <Text style={[styles.centerTextLarge, { color: isDark ? '#FFFFFF' : '#111315' }]}>
            ${formatCurrency(bigAmount)}
          </Text>
          <Text style={[styles.centerTextSmall, { color: isDark ? '#9BA1A6' : '#6E7377' }]}>
            {caption}
          </Text>
        </View>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  chartContainer: {
    justifyContent: 'center',
    alignItems: 'center',
    marginTop: 20,
    marginBottom: 20,
  },
  chartWrapper: {
    width: 160,
    height: 160,
    justifyContent: 'center',
    alignItems: 'center',
    position: 'relative',
  },
  svg: {
    transform: [{ rotate: '-90deg' }],
  },
  centerTextContainer: {
    position: 'absolute',
    justifyContent: 'center',
    alignItems: 'center',
    width: '100%',
    height: '100%',
  },
  centerTextLarge: {
    fontSize: 24,
    fontWeight: '700',
    textAlign: 'center',
  },
  centerTextSmall: {
    fontSize: 12,
    fontWeight: '400',
    textAlign: 'center',
    marginTop: 4,
  },
});

export default RentChart;
