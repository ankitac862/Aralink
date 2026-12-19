import { useCallback, useEffect, useMemo, useState } from 'react';

import { fetchMyManagedProperties, type ManagedProperty } from '@/lib/propertyManagers';
import { usePropertyStore } from '@/store/propertyStore';

export interface ManagedPropertyInfo {
  label: string;
  /** The landlord the property is managed for, when known. */
  landlordName: string | null;
}

/** Same rule the server uses: name, else street address, else "Property". */
function storeLabel(p: { name?: string; address1?: string }): string {
  return p.name?.trim() || p.address1?.trim() || 'Property';
}

/**
 * Section labels for the property-manager layout: each property's label and landlord.
 * Does nothing unless `enabled` (landlords and tenants pass false). Landlord names come from
 * phase 1's `get_my_managed_properties`; if that isn't available yet, labels still come from
 * the property store and the landlord line is left out.
 */
export function useManagedProperties(enabled: boolean) {
  const properties = usePropertyStore((s) => s.properties);
  const [managed, setManaged] = useState<ManagedProperty[]>([]);

  // Reload when the number of properties changes (one was assigned or removed).
  const propertyCount = properties.length;
  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    fetchMyManagedProperties()
      .then(({ properties: rows }) => {
        if (!cancelled) setManaged(rows);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [enabled, propertyCount]);

  const byId = useMemo(() => {
    const map: Record<string, ManagedPropertyInfo> = {};
    if (!enabled) return map;
    for (const p of properties) map[p.id] = { label: storeLabel(p), landlordName: null };
    for (const m of managed) {
      map[m.propertyId] = { label: m.label || map[m.propertyId]?.label || 'Property', landlordName: m.landlordName };
    }
    return map;
  }, [enabled, properties, managed]);

  const labelOf = useCallback((propertyId: string) => byId[propertyId]?.label ?? 'Property', [byId]);

  return { byId, labelOf };
}
