// Looq theme: a calm blue, status colors shared by badges, host cards and charts.
import { createTheme, type MantineColorsTuple } from '@mantine/core';

const looq: MantineColorsTuple = [
  '#e8f3ff',
  '#d3e6fb',
  '#a6cbf5',
  '#76aeef',
  '#4e96ea',
  '#3687e8',
  '#1c7ed6',
  '#1a6dba',
  '#155fa5',
  '#0b5190',
];

export const theme = createTheme({
  primaryColor: 'looq',
  colors: { looq },
  fontFamily: 'Inter, system-ui, sans-serif',
  defaultRadius: 'md',
  // touch targets of at least 44 px (CLIENT.md, mobile first)
  components: {
    Button: { defaultProps: { size: 'md' } },
    TextInput: { defaultProps: { size: 'md' } },
    PasswordInput: { defaultProps: { size: 'md' } },
    ActionIcon: { defaultProps: { size: 44 } },
    SegmentedControl: { defaultProps: { size: 'md' } },
  },
});

/** Mantine color per series/host status. */
export const STATUS_COLOR = {
  ok: 'green',
  warning: 'yellow',
  critical: 'red',
  unknown: 'gray',
  down: 'dark',
} as const;

export type Status = keyof typeof STATUS_COLOR;
