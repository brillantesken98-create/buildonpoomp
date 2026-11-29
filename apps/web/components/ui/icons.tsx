// The site's small icons: one set, 24px box, round caps and joins, currentColor, 2px stroke (they sit beside 600 text).
import type { ReactNode, SVGProps } from "react";

type IconProps = Omit<SVGProps<SVGSVGElement>, "children">;
function Icon({ children, ...rest }: IconProps & { children: ReactNode }) {
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" focusable="false" {...rest}>
      {children}
    </svg>
  );
}

export const CloseIcon = (p: IconProps) => <Icon {...p}><path d="M6 6l12 12M18 6L6 18" /></Icon>;
export const PlusIcon = (p: IconProps) => <Icon {...p}><path d="M12 5v14M5 12h14" /></Icon>;
export const CheckIcon = (p: IconProps) => <Icon {...p}><path d="M5 12.5l4.5 4.5L19 7.5" /></Icon>;
export const PencilIcon = (p: IconProps) => <Icon {...p}><path d="M4 20l1-4.5L16.5 4a2.1 2.1 0 013 3L8 18.5 4 20zM14.5 6l3 3" /></Icon>;
export const ArrowLeftIcon = (p: IconProps) => <Icon {...p}><path d="M19 12H5M11 6l-6 6 6 6" /></Icon>;
export const ArrowRightIcon = (p: IconProps) => <Icon {...p}><path d="M5 12h14M13 6l6 6-6 6" /></Icon>;
export const AlertIcon = (p: IconProps) => <Icon {...p}><circle cx="12" cy="12" r="9" /><path d="M12 7.5v5.5M12 16.5v.1" /></Icon>;
export const LockIcon = (p: IconProps) => <Icon {...p}><rect x="5" y="10.5" width="14" height="10" rx="3" fill="currentColor" stroke="none" /><path d="M8.5 10.5V8a3.5 3.5 0 017 0v2.5" /></Icon>;
export const SearchIcon = (p: IconProps) => <Icon {...p}><circle cx="11" cy="11" r="6.5" /><path d="M16 16l4 4" /></Icon>;
export const PlayIcon = (p: IconProps) => <Icon {...p}><path d="M8 5.5v13l11-6.5-11-6.5z" fill="currentColor" /></Icon>;
export const PauseIcon = (p: IconProps) => <Icon {...p}><path d="M8 6v12M16 6v12" strokeWidth="3" /></Icon>;
export const ReplayIcon = (p: IconProps) => <Icon {...p}><path d="M4.5 12a7.5 7.5 0 107.5-7.5H7.5M10.5 1.5l-3 3 3 3" /></Icon>;
export const CopyIcon = (p: IconProps) => <Icon {...p}><rect x="8" y="8" width="12" height="12" rx="3" /><path d="M16 8V6.5A2.5 2.5 0 0013.500 4h-7A2.500 2.500 0 004 6.500v7A2.500 2.500 0 006.500 16H8" /></Icon>;
export const ExternalIcon = (p: IconProps) => <Icon {...p}><path d="M13 5h6v6M19 5l-8 8M17 14v3.5a2.500 2.500 0 01-2.500 2.500h-8A2.500 2.500 0 014 17.500v-8A2.500 2.500 0 016.500 7H10" /></Icon>;
export const ChevronLeftIcon = (p: IconProps) => <Icon {...p}><path d="M14.5 6l-6 6 6 6" /></Icon>;
export const ChevronRightIcon = (p: IconProps) => <Icon {...p}><path d="M9.5 6l6 6-6 6" /></Icon>;
// The rail's tabs: outline at rest; the current tab's icon takes a fill (set data-on).
export const HomeTabIcon = (p: IconProps) => <Icon {...p}><rect x="3" y="6.5" width="18" height="11" rx="3.5" /><path d="M11.5 6.500v11" /><circle cx="7.6" cy="11.300" r="1.100" fill="currentColor" stroke="none" /><circle cx="16" cy="11.300" r="1.100" fill="currentColor" stroke="none" /></Icon>;
export const LaunchTabIcon = (p: IconProps) => <Icon {...p}><path d="M12 3c3.200 2.200 4.500 5.400 4.500 9v3h-9v-3c0-3.600 1.300-6.800 4.500-9z" /><path d="M7.500 13l-2.500 2.500V18l2.500-1M16.500 13l2.500 2.500V18l-2.500-1M10.500 18.500l1.500 2.500 1.500-2.500" /><circle cx="12" cy="9.500" r="1.400" /></Icon>;
export const HowTabIcon = (p: IconProps) => <Icon {...p}><rect x="3.500" y="13.500" width="7.500" height="6" rx="2" /><rect x="13" y="13.500" width="7.500" height="6" rx="2" /><rect x="8" y="5" width="8" height="6" rx="2" /></Icon>;
export const QuestionsTabIcon = (p: IconProps) => <Icon {...p}><path d="M5.500 4.500h13a2.500 2.500 0 012.500 2.500v8a2.500 2.500 0 01-2.500 2.500H12l-4.500 3.500v-3.500h-2A2.500 2.500 0 013 15V7a2.500 2.500 0 012.500-2.500z" /><path d="M9.800 9.300a2.300 2.300 0 114 1.500c-.700.600-1.500 1-1.500 2M12.300 14.900v.1" /></Icon>;
