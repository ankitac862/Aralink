import React from 'react';
import { StyleSheet, TouchableOpacity, Text, View, Alert } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';
import * as DocumentPicker from 'expo-document-picker';

import { useAppTheme } from '@/hooks/use-app-theme';

export interface UploadedFile {
  uri: string;
  name: string;
  size?: number;
  mimeType?: string;
}

interface UploadButtonProps {
  label?: string;
  onUpload: (file: UploadedFile) => void;
  maxSizeBytes?: number;
}

export function UploadButton({ label = 'Add Photos/Video', onUpload, maxSizeBytes = 1024 * 1024 }: UploadButtonProps) {
  const t = useAppTheme();
  const handlePick = async () => {
    const result = await DocumentPicker.getDocumentAsync({
      copyToCacheDirectory: true,
      type: ['image/*', 'video/*'],
    });

    if (!result.canceled && result.assets?.length) {
      const asset = result.assets[0];
      if (asset.size && asset.size > maxSizeBytes) {
        Alert.alert('File Too Large', 'Please upload files smaller than 1MB.');
        return;
      }
      onUpload({
        uri: asset.uri,
        name: asset.name ?? 'attachment',
        size: asset.size,
        mimeType: asset.mimeType,
      });
    }
  };

  return (
    <TouchableOpacity
      style={[styles.button, { borderColor: t.border, backgroundColor: t.subtle }]}
      onPress={handlePick}
      accessibilityRole="button"
      accessibilityLabel={label}>
      <MaterialCommunityIcons name="plus-circle-outline" size={22} color={t.text} />
      <View>
        <Text style={[styles.label, { color: t.text }]}>{label}</Text>
        <Text style={[styles.hint, { color: t.textSecondary }]}>Max 1MB each</Text>
      </View>
    </TouchableOpacity>
  );
}

const styles = StyleSheet.create({
  button: {
    borderWidth: 1,
    borderStyle: 'dashed',
    borderRadius: 14,
    padding: 14,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 12,
  },
  label: {
    fontSize: 15,
    fontWeight: '600',
  },
  hint: {
    fontSize: 12,
  },
});

export default UploadButton;

