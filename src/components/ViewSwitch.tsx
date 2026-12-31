import { strings } from "../strings";

export type ViewMode = "tree" | "network";

const MODES: { mode: ViewMode; label: string }[] = [
  { mode: "tree", label: strings.viewTree },
  { mode: "network", label: strings.viewNetwork },
];

export function ViewSwitch({
  mode,
  onChange,
}: {
  mode: ViewMode;
  onChange: (mode: ViewMode) => void;
}) {
  return (
    <div className="view-switch" role="group" aria-label={strings.viewSwitchLabel}>
      {MODES.map((option) => (
        <button
          key={option.mode}
          type="button"
          aria-pressed={mode === option.mode}
          onClick={() => onChange(option.mode)}
        >
          {option.label}
        </button>
      ))}
    </div>
  );
}
