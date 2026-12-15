import { Input, SegmentedControl, useMantineColorScheme } from '@mantine/core';
import { useT } from '../i18n/i18n.tsx';

/** System / light / dark. Mantine keeps the choice in localStorage, so it is per device. */
export function ThemePicker() {
  const t = useT();
  const { colorScheme, setColorScheme } = useMantineColorScheme();
  return (
    <Input.Wrapper label={t.me.theme}>
      <SegmentedControl
        fullWidth
        data-testid="theme"
        value={colorScheme}
        onChange={(v) => setColorScheme(v as 'auto' | 'light' | 'dark')}
        data={[
          { value: 'auto', label: t.me.themeAuto },
          { value: 'light', label: t.me.themeLight },
          { value: 'dark', label: t.me.themeDark },
        ]}
      />
    </Input.Wrapper>
  );
}
