/**
 * Landlord / manager: files shared with tenants, with Upload and Remove.
 * - Tenant Detail: <DocumentsCard propertyId tenantRecordId tenantName /> — that tenant's files
 *   plus the property-wide ones (marked "All tenants"; removable from Property Detail only).
 *   Uploads go to that tenant only.
 * - Property Detail: <DocumentsCard propertyId /> — files for every tenant of the property.
 * Hidden until the tenant-documents migration has been applied.
 */
import { MaterialCommunityIcons } from '@expo/vector-icons';
import { useFocusEffect } from 'expo-router';
import { useCallback, useState } from 'react';
import { ActivityIndicator, Alert, StyleSheet, TouchableOpacity, View, type StyleProp, type ViewStyle } from 'react-native';

import { ThemedText } from '@/components/themed-text';
import { useColorScheme } from '@/hooks/use-color-scheme';
import {
  documentIcon,
  fetchSharedDocuments,
  formatFileSize,
  openDocument,
  pickAndShareDocument,
  removeSharedDocument,
  type SharedDocument,
} from '@/lib/tenantDocuments';

function shortDate(iso: string): string {
  const d = new Date(iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
}

interface DocumentsCardProps {
  propertyId: string;
  /** Tenant Detail: that tenant's tenants.id. Omit on Property Detail (property-wide files). */
  tenantRecordId?: string | null;
  tenantName?: string;
  style?: StyleProp<ViewStyle>;
}

export function DocumentsCard({ propertyId, tenantRecordId = null, tenantName, style }: DocumentsCardProps) {
  const isDark = useColorScheme() === 'dark';
  const [documents, setDocuments] = useState<SharedDocument[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [notSetUp, setNotSetUp] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);

  const tenantMode = !!tenantRecordId;
  const who = tenantName?.trim() || 'The tenant';

  const load = useCallback(async () => {
    const result = await fetchSharedDocuments(propertyId, tenantRecordId);
    setDocuments(result.documents);
    setNotSetUp(result.notSetUp);
    setLoaded(true);
  }, [propertyId, tenantRecordId]);

  useFocusEffect(
    useCallback(() => {
      load();
    }, [load])
  );

  const cardBg = isDark ? '#1A1B1E' : '#FFFFFF';
  const borderColor = isDark ? '#26282C' : '#E5E5E7';
  const textColor = isDark ? '#FFFFFF' : '#111315';
  const secondary = isDark ? '#9BA1A6' : '#6E7377';

  const handleUpload = async () => {
    setUploading(true);
    const { result, canceled, error } = await pickAndShareDocument({ propertyId, tenantRecordId });
    setUploading(false);
    if (canceled) return;
    if (error || !result) {
      Alert.alert('Upload failed', error || 'Something went wrong. Please try again.');
      return;
    }
    load();
    const notified = result.recipients.length;
    let message: string;
    if (tenantMode) {
      message = notified > 0
        ? `${who} can see it in My documents and has been notified.`
        : `${who} will see it in My documents once they sign in to the app.`;
    } else {
      message = notified > 0
        ? `Shared with every tenant here. ${notified} ${notified === 1 ? 'tenant was' : 'tenants were'} notified.`
        : 'Tenants will see it in My documents once they sign in or move in.';
    }
    Alert.alert('File shared', message);
  };

  const handleOpen = async (doc: SharedDocument) => {
    setBusyId(doc.id);
    const { error } = await openDocument(doc.storage_path);
    setBusyId(null);
    if (error) Alert.alert('Could not open', error);
  };

  const confirmRemove = (doc: SharedDocument) => {
    const effect = doc.tenant_record_id
      ? `${who} will no longer see it.`
      : 'Tenants at this property will no longer see it.';
    Alert.alert('Remove this file?', `"${doc.file_name}" will be deleted. ${effect}`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Remove',
        style: 'destructive',
        onPress: async () => {
          setBusyId(doc.id);
          const { error } = await removeSharedDocument(doc.id);
          setBusyId(null);
          if (error) {
            Alert.alert('Could not remove', error);
            return;
          }
          setDocuments((prev) => prev.filter((d) => d.id !== doc.id));
        },
      },
    ]);
  };

  if (!loaded || notSetUp) return null;

  const renderRow = (doc: SharedDocument, index: number) => {
    const propertyWide = !doc.tenant_record_id;
    // On Tenant Detail, property-wide files are managed from Property Detail.
    const canRemove = !(tenantMode && propertyWide);
    const meta = [shortDate(doc.created_at), formatFileSize(doc.file_size), tenantMode && propertyWide ? 'All tenants' : '']
      .filter(Boolean)
      .join(' · ');
    const busy = busyId === doc.id;
    return (
      <View
        key={doc.id}
        style={[styles.row, index > 0 && { borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: borderColor }]}
      >
        <TouchableOpacity
          style={styles.rowMain}
          onPress={() => handleOpen(doc)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`Open ${doc.file_name}`}
        >
          <MaterialCommunityIcons name={documentIcon(doc.file_name, doc.mime_type) as any} size={22} color={textColor} />
          <View style={styles.rowBody}>
            <ThemedText style={[styles.rowTitle, { color: textColor }]} numberOfLines={1}>
              {doc.file_name}
            </ThemedText>
            <ThemedText style={[styles.rowMeta, { color: secondary }]} numberOfLines={1}>
              {meta}
            </ThemedText>
          </View>
        </TouchableOpacity>
        {busy ? (
          <View style={styles.iconBtn}>
            <ActivityIndicator size="small" color={secondary} />
          </View>
        ) : canRemove ? (
          <TouchableOpacity
            style={styles.iconBtn}
            onPress={() => confirmRemove(doc)}
            accessibilityRole="button"
            accessibilityLabel={`Remove ${doc.file_name}`}
          >
            <MaterialCommunityIcons name="trash-can-outline" size={20} color={secondary} />
          </TouchableOpacity>
        ) : null}
      </View>
    );
  };

  return (
    <View style={[styles.card, { backgroundColor: cardBg, borderColor }, style]}>
      <ThemedText style={[styles.title, { color: textColor }]}>Documents</ThemedText>
      <ThemedText style={[styles.subtitle, { color: secondary }]}>
        {tenantMode
          ? `Files you upload here appear in ${tenantName?.trim() || 'the tenant'}'s My documents.`
          : 'Files you upload here appear in My documents for every tenant at this property, including people who move in later.'}
      </ThemedText>

      <TouchableOpacity
        style={[styles.uploadBtn, { borderColor }, uploading && styles.disabled]}
        onPress={handleUpload}
        disabled={uploading}
        accessibilityRole="button"
        accessibilityLabel={tenantMode ? `Upload a file for ${who}` : 'Upload a file for all tenants'}
      >
        {uploading ? (
          <ActivityIndicator size="small" color={textColor} />
        ) : (
          <MaterialCommunityIcons name="file-upload-outline" size={18} color={textColor} />
        )}
        <ThemedText style={[styles.uploadText, { color: textColor }]}>{uploading ? 'Uploading…' : 'Upload file'}</ThemedText>
      </TouchableOpacity>

      {documents.length === 0 ? (
        <ThemedText style={[styles.empty, { color: secondary }]}>No files shared yet.</ThemedText>
      ) : (
        <View>{documents.map(renderRow)}</View>
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  card: { borderRadius: 16, borderWidth: 1, padding: 16, marginVertical: 8, gap: 10 },
  title: { fontSize: 16, fontWeight: '700' },
  subtitle: { fontSize: 13, lineHeight: 18 },
  uploadBtn: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, minHeight: 44, borderRadius: 10, borderWidth: 1 },
  uploadText: { fontSize: 15, fontWeight: '600' },
  disabled: { opacity: 0.6 },
  row: { flexDirection: 'row', alignItems: 'center', gap: 4 },
  rowMain: { flex: 1, minWidth: 0, flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 52, paddingVertical: 6 },
  rowBody: { flex: 1, minWidth: 0 },
  rowTitle: { fontSize: 15, fontWeight: '600' },
  rowMeta: { fontSize: 12, marginTop: 2 },
  iconBtn: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  empty: { fontSize: 13 },
});
