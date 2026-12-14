import React from 'react';
import { ScrollView, StyleSheet } from 'react-native';
import { useSelector } from 'react-redux';
import { Chip } from '../ui';
import { selectLanguage } from '../features/ui/uiSlice';
import { t } from '../lib/i18n';

/** @param {{ categories: {id:string,name:string}[], selected: string|null, onSelect: (id: string|null) => void }} props */
export function CategoryChips({ categories, selected, onSelect }) {
  const lang = useSelector(selectLanguage);
  return (
    <ScrollView
      horizontal
      showsHorizontalScrollIndicator={false}
      style={styles.strip}
      contentContainerStyle={styles.row}
      keyboardShouldPersistTaps="handled"
    >
      <Chip label={t('shopAll', lang)} selected={!selected} onPress={() => onSelect(null)} />
      {categories.map((c) => (
        <Chip
          key={c.id}
          label={c.name}
          selected={selected === c.id}
          onPress={() => onSelect(c.id)}
        />
      ))}
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  // Keeps its own height: a horizontal ScrollView otherwise grows like flex: 1 (tracker 15 Dec).
  strip: { flexGrow: 0, flexShrink: 0 },
  row: { gap: 8, paddingHorizontal: 20, paddingVertical: 4 },
});
