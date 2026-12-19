import React, { useState } from 'react';
import { Modal, StyleSheet, TouchableOpacity, View, Text, FlatList } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useAppTheme } from '@/hooks/use-app-theme';

interface Option {
  label: string;
  value: string;
  icon?: string;
}

interface CategoryDropdownProps {
  value: string;
  onSelect: (value: string) => void;
  options: Option[];
  placeholder?: string;
}

export function CategoryDropdown({ value, onSelect, options, placeholder = 'Select category' }: CategoryDropdownProps) {
  const t = useAppTheme();
  const [visible, setVisible] = useState(false);
  const selected = options.find((opt) => opt.value === value);

  const handleSelect = (option: Option) => {
    onSelect(option.value);
    setVisible(false);
  };

  return (
    <>
      <TouchableOpacity
        style={[styles.field, { backgroundColor: t.subtle, borderColor: t.border }]}
        onPress={() => setVisible(true)}
        accessibilityRole="button"
        accessibilityLabel={`Category: ${selected ? selected.label : placeholder}`}>
        <View style={styles.fieldInner}>
          {selected?.icon ? (
            <MaterialCommunityIcons name={selected.icon as any} size={18} color={t.text} style={{ marginRight: 8 }} />
          ) : null}
          <Text style={[styles.valueText, { color: selected ? t.text : t.textSecondary }]}>
            {selected ? selected.label : placeholder}
          </Text>
        </View>
        <MaterialCommunityIcons name="chevron-down" size={20} color={t.textSecondary} />
      </TouchableOpacity>

      <Modal transparent visible={visible} animationType="fade" onRequestClose={() => setVisible(false)}>
        <TouchableOpacity style={styles.modalBackdrop} activeOpacity={1} onPress={() => setVisible(false)}>
          <View style={[styles.modalCard, { backgroundColor: t.card }]}>
            <FlatList
              data={options}
              keyExtractor={(item) => item.value}
              ItemSeparatorComponent={() => <View style={[styles.separator, { backgroundColor: t.border }]} />}
              renderItem={({ item }) => (
                <TouchableOpacity style={styles.optionRow} onPress={() => handleSelect(item)}>
                  <View style={styles.optionLeft}>
                    {item.icon ? (
                      <MaterialCommunityIcons
                        name={item.icon as any}
                        size={20}
                        color={t.textSecondary}
                        style={{ marginRight: 12 }}
                      />
                    ) : null}
                    <Text style={[styles.optionLabel, { color: t.text }]}>{item.label}</Text>
                  </View>
                  {item.value === value ? (
                    <MaterialCommunityIcons name="check" size={18} color={t.accent} />
                  ) : null}
                </TouchableOpacity>
              )}
            />
          </View>
        </TouchableOpacity>
      </Modal>
    </>
  );
}

const styles = StyleSheet.create({
  field: {
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 16,
    paddingVertical: 12,
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  fieldInner: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  valueText: {
    fontSize: 16,
    fontWeight: '500',
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.4)',
    justifyContent: 'center',
    padding: 24,
  },
  modalCard: {
    borderRadius: 16,
    padding: 12,
    maxHeight: '70%',
  },
  optionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingVertical: 12,
    minHeight: 48,
  },
  optionLeft: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  optionLabel: {
    fontSize: 16,
    fontWeight: '500',
  },
  separator: {
    height: StyleSheet.hairlineWidth,
  },
});

export default CategoryDropdown;
