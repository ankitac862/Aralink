import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

import { useAppTheme } from '@/hooks/use-app-theme';

interface ProgressHeaderProps {
  title: string;
  subtitle?: string;
  step?: number;
  totalSteps?: number;
}

export function ProgressHeader({ title, subtitle, step, totalSteps }: ProgressHeaderProps) {
  const t = useAppTheme();
  const progress = step && totalSteps ? (step / totalSteps) * 100 : 0;

  return (
    <View style={styles.container}>
      {step && totalSteps ? (
        <View style={styles.stepRow}>
          <Text style={[styles.stepText, { color: t.textSecondary }]}>
            Step {step} of {totalSteps}
          </Text>
        </View>
      ) : null}
      <Text style={[styles.title, { color: t.text }]}>{title}</Text>
      {subtitle ? <Text style={[styles.subtitle, { color: t.textSecondary }]}>{subtitle}</Text> : null}
      {step && totalSteps ? (
        <View style={[styles.progressBar, { backgroundColor: t.chip }]}>
          <View style={[styles.progressFill, { width: `${progress}%`, backgroundColor: t.accent }]} />
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 24,
  },
  stepRow: {
    marginBottom: 4,
  },
  stepText: {
    fontSize: 12,
  },
  title: {
    fontSize: 24,
    fontWeight: '700',
    marginBottom: 4,
  },
  subtitle: {
    fontSize: 14,
    marginBottom: 12,
  },
  progressBar: {
    height: 6,
    borderRadius: 999,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
  },
});

export default ProgressHeader;
