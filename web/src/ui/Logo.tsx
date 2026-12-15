import { Image } from '@mantine/core';

/** The Looq wordmark: a light-on-dark and a dark-on-light file, the color scheme picks one. */
export function Logo({ h = 22 }: { h?: number }) {
  return (
    <>
      <Image src="/logo-on-white.svg" alt="Looq" h={h} w="auto" fit="contain" darkHidden />
      <Image src="/logo-on-dark.svg" alt="Looq" h={h} w="auto" fit="contain" lightHidden />
    </>
  );
}
