import React from 'react';
import { Image, StyleSheet, TouchableOpacity, View, Text } from 'react-native';
import { MaterialCommunityIcons } from '@expo/vector-icons';

import { useAppTheme } from '@/hooks/use-app-theme';
import { UploadedFile } from './UploadButton';

interface FilePreviewProps {
  files: UploadedFile[];
  onRemove?: (uri: string) => void;
}

export function FilePreview({ files, onRemove }: FilePreviewProps) {
  const t = useAppTheme();
  if (!files.length) {
    return null;
  }

  return (
    <View style={styles.grid}>
      {files.map((file) => (
        <View key={file.uri} style={[styles.card, { backgroundColor: t.chip }]}>
          {file.mimeType?.startsWith('image') ? (
            <Image source={{ uri: file.uri }} style={styles.image} />
          ) : (
            <View style={styles.file}>
              <MaterialCommunityIcons name="file-video" size={28} color={t.textSecondary} />
              <Text numberOfLines={1} style={[styles.fileName, { color: t.text }]}>
                {file.name}
              </Text>
            </View>
          )}
          {onRemove ? (
            <TouchableOpacity
              style={styles.closeButton}
              onPress={() => onRemove(file.uri)}
              hitSlop={12}
              accessibilityRole="button"
              accessibilityLabel={`Remove ${file.name}`}>
              <MaterialCommunityIcons name='close' size={16} color="#fff" />
            </TouchableOpacity>
          ) : null}
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 12,
  },
  card: {
    width: 100,
    height: 100,
    borderRadius: 12,
    overflow: 'hidden',
    position: 'relative',
  },
  image: {
    width: '100%',
    height: '100%',
  },
  file: {
    alignItems: 'center',
    justifyContent: 'center',
    flex: 1,
    padding: 8,
    gap: 4,
  },
  fileName: {
    fontSize: 11,
  },
  // Dark disc over the photo, so it reads on any image in either theme.
  closeButton: {
    position: 'absolute',
    top: 4,
    right: 4,
    backgroundColor: 'rgba(0,0,0,0.6)',
    borderRadius: 999,
    padding: 4,
  },
});

export default FilePreview;
