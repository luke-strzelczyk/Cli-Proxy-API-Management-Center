import { ProviderArtwork } from '@/components/common/ProviderArtwork';
import {
  getAuthFileIcon,
  getThemeSurfaceIconBackground,
  isThemeSurfaceIconProvider,
  type ResolvedTheme,
} from '@/features/authFiles/constants';
import styles from './ProviderMark.module.scss';

export type ProviderMarkProps = {
  provider: string;
  /** Provider name: tooltip, and its first letter when no artwork exists. */
  label: string;
  resolvedTheme: ResolvedTheme;
  size?: number;
  className?: string;
};

/**
 * lgb: one provider logo for every credential listing (auth-file rows and cards, quota rows and
 * cards, timeline lanes), so the same account carries the same mark everywhere. Decorative: the
 * provider name is always written next to it.
 */
export function ProviderMark({
  provider,
  label,
  resolvedTheme,
  size = 20,
  className,
}: ProviderMarkProps) {
  const onSurface = isThemeSurfaceIconProvider(provider);
  return (
    <span
      className={[styles.mark, onSurface ? styles.onSurface : '', className]
        .filter(Boolean)
        .join(' ')}
      style={{
        width: size,
        height: size,
        ...(onSurface ? { background: getThemeSurfaceIconBackground(resolvedTheme) } : {}),
      }}
      title={label}
      aria-hidden="true"
    >
      <ProviderArtwork
        provider={provider}
        src={getAuthFileIcon(provider, resolvedTheme)}
        className={styles.image}
      >
        <span className={styles.letter}>{label.slice(0, 1).toUpperCase()}</span>
      </ProviderArtwork>
    </span>
  );
}
