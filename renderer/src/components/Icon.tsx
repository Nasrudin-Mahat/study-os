import {
  AddRegular,
  AlertFilled,
  AlertRegular,
  ArrowSyncRegular,
  ArrowUndoRegular,
  CheckmarkRegular,
  DismissRegular,
  DocumentTextRegular,
  LinkRegular,
  BookFilled,
  BookRegular,
  BriefcaseRegular,
  CalendarLtrFilled,
  CalendarLtrRegular,
  CheckmarkCircleFilled,
  CheckmarkCircleRegular,
  ChevronDownRegular,
  ChevronLeftRegular,
  ChevronRightRegular,
  ClockRegular,
  CodeRegular,
  CompassNorthwestFilled,
  CompassNorthwestRegular,
  DatabaseRegular,
  DeveloperBoardRegular,
  DocumentRegular,
  MoleculeRegular,
  PersonRegular,
  WindowConsoleRegular,
  HomeFilled,
  HomeRegular,
  LayerRegular,
  MathFormulaRegular,
  ImageRegular,
  MicRegular,
  SearchRegular,
  SettingsFilled,
  SettingsRegular,
  SparkleFilled,
  SparkleRegular,
  WarningRegular,
} from '@fluentui/react-icons';
import type { FluentIcon } from '@fluentui/react-icons';

/**
 * The app's icon system: Microsoft Fluent UI System Icons.
 *
 * Everything goes through this one component rather than importing Fluent
 * glyphs directly at each call site, so size and Regular/Filled policy stay
 * consistent and a swapped glyph is a one-line change here. Fluent's sizeless
 * exports scale from `font-size`, so `size` maps straight onto that and the
 * icon inherits `currentColor` from whatever it sits in.
 *
 * Size scale (keep to these):
 *   16 — metadata, chevrons, menu rows, compact controls
 *   20 — sidebar navigation, buttons, most controls
 *   24 — prominent/feature-level actions
 *   28 — course tiles, where the glyph is the course's primary identifier
 */

export type IconName =
  | 'home'
  | 'check-circle'
  | 'image'
  | 'calendar'
  | 'sparkles'
  | 'compass'
  | 'settings'
  | 'search'
  | 'bell'
  | 'book'
  | 'note'
  | 'mic'
  | 'plus'
  | 'chevron-down'
  | 'chevron-left'
  | 'chevron-right'
  | 'clock'
  | 'alert'
  | 'layers'
  | 'person'
  | 'arrow-undo'
  | 'arrow-sync'
  | 'checkmark'
  | 'dismiss'
  | 'document-text'
  | 'link'
  | 'warning'
  // Subject glyphs for course identity
  | 'code'
  | 'terminal'
  | 'database'
  | 'circuit'
  | 'math'
  | 'physics'
  | 'engineering';

/**
 * Regular is the default everywhere. A Filled counterpart exists only where
 * an active/selected state needs to read differently — that's the Fluent
 * convention Windows 11 uses, and it avoids leaning on colour alone.
 */
const ICONS: Record<IconName, { regular: FluentIcon; filled?: FluentIcon }> = {
  home: { regular: HomeRegular, filled: HomeFilled },
  'check-circle': { regular: CheckmarkCircleRegular, filled: CheckmarkCircleFilled },
  calendar: { regular: CalendarLtrRegular, filled: CalendarLtrFilled },
  sparkles: { regular: SparkleRegular, filled: SparkleFilled },
  compass: { regular: CompassNorthwestRegular, filled: CompassNorthwestFilled },
  settings: { regular: SettingsRegular, filled: SettingsFilled },
  search: { regular: SearchRegular },
  bell: { regular: AlertRegular, filled: AlertFilled },
  book: { regular: BookRegular, filled: BookFilled },
  note: { regular: DocumentRegular },
  mic: { regular: MicRegular },
  plus: { regular: AddRegular },
  'chevron-down': { regular: ChevronDownRegular },
  'chevron-left': { regular: ChevronLeftRegular },
  'chevron-right': { regular: ChevronRightRegular },
  clock: { regular: ClockRegular },
  alert: { regular: WarningRegular },
  layers: { regular: LayerRegular },
  person: { regular: PersonRegular },
  'arrow-undo': { regular: ArrowUndoRegular },
  'arrow-sync': { regular: ArrowSyncRegular },
  checkmark: { regular: CheckmarkRegular },
  dismiss: { regular: DismissRegular },
  'document-text': { regular: DocumentTextRegular },
  link: { regular: LinkRegular },
  warning: { regular: WarningRegular },
  code: { regular: CodeRegular },
  terminal: { regular: WindowConsoleRegular },
  database: { regular: DatabaseRegular },
  circuit: { regular: DeveloperBoardRegular },
  math: { regular: MathFormulaRegular },
  image: { regular: ImageRegular },
  // Fluent has no atom/orbit glyph; Molecule is the closest match in the
  // same family and reads as physical science at a glance.
  physics: { regular: MoleculeRegular },
  engineering: { regular: BriefcaseRegular },
};

export default function Icon({
  name,
  size = 20,
  filled = false,
  className,
}: {
  name: IconName;
  /** 16 | 20 | 24 | 28 — stay on the scale so equivalent controls match.
   *  28 is reserved for the course tiles, where the glyph is the identity. */
  size?: 16 | 20 | 24 | 28;
  /** Use only for an active/selected state. */
  filled?: boolean;
  className?: string;
}) {
  const entry = ICONS[name];
  const Glyph = (filled && entry.filled) || entry.regular;
  return (
    <Glyph
      className={className}
      fontSize={size}
      aria-hidden="true"
      // Fluent renders currentColor, so the icon follows the surrounding
      // text colour through hover, active and disabled states for free.
      style={{ display: 'block' }}
    />
  );
}
