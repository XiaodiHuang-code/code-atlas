import { useTheme } from '../theme';

export default function BrandMark({ size = 32, className = '' }) {
  const { isDark } = useTheme();
  return (
    <img
      className={`brand-mark ${className}`.trim()}
      src={isDark ? '/code-atlas-mark-dark.svg' : '/code-atlas-mark.svg'}
      width={size}
      height={size}
      alt=""
      aria-hidden="true"
    />
  );
}
