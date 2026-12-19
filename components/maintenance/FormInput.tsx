import React from 'react';
import { View, Text, StyleSheet } from 'react-native';

import { useAppTheme } from '@/hooks/use-app-theme';

interface FormInputProps {
  label: string;
  description?: string;
  children: React.ReactNode;
  error?: string;
}

export function FormInput({ label, description, children, error }: FormInputProps) {
  const t = useAppTheme();
  return (
    <View style={styles.container}>
      <View style={styles.labelRow}>
        <Text style={[styles.label, { color: t.text }]}>{label}</Text>
        {description ? <Text style={[styles.description, { color: t.textSecondary }]}>{description}</Text> : null}
      </View>
      {children}
      {error ? <Text style={[styles.error, { color: t.danger }]}>{error}</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    marginBottom: 16,
    gap: 8,
  },
  labelRow: {
    gap: 4,
  },
  label: {
    fontSize: 14,
    fontWeight: '600',
  },
  description: {
    fontSize: 12,
  },
  error: {
    fontSize: 12,
  },
});

export default FormInput;
