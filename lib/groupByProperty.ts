/**
 * Groups list rows by property for the property-manager layout ("12 Oak St — 3 tenants").
 * Pure, so it can be tested on its own. Landlord screens don't use it.
 */
export interface PropertyGroup<T> {
  /** null for the "Other" section (rows without a property). */
  propertyId: string | null;
  label: string;
  items: T[];
}

/**
 * Sections are ordered by label (case-insensitive, numbers compared naturally), with rows that
 * have no property last under "Other". Rows keep their incoming order within a section.
 */
export function groupByProperty<T>(
  items: T[],
  getPropertyId: (item: T) => string | null | undefined,
  labelOf: (propertyId: string) => string,
): PropertyGroup<T>[] {
  const byProperty = new Map<string, T[]>();
  const other: T[] = [];

  for (const item of items) {
    const propertyId = getPropertyId(item);
    if (!propertyId) {
      other.push(item);
      continue;
    }
    const list = byProperty.get(propertyId);
    if (list) list.push(item);
    else byProperty.set(propertyId, [item]);
  }

  const sections: PropertyGroup<T>[] = [...byProperty.entries()]
    .map(([propertyId, list]) => ({ propertyId, label: labelOf(propertyId), items: list }))
    .sort((a, b) => a.label.localeCompare(b.label, undefined, { sensitivity: 'base', numeric: true }));

  if (other.length > 0) sections.push({ propertyId: null, label: 'Other', items: other });
  return sections;
}
