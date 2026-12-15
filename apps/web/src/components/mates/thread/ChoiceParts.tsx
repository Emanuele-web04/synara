import { Fragment, type ReactNode } from "react";

import { useTranslation } from "~/i18n";

import { CapsuleButton } from "../kit/controls";
import { Icon } from "../kit/Icon";
import { LETTERS } from "./cardKeys";

export function ChoiceHead({
  title,
  children,
}: {
  readonly title: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <div className="choice__head">
      <p className="choice__title">{title}</p>
      {children}
    </div>
  );
}

export interface ChoiceRow {
  readonly id: string;
  readonly label: string;
  readonly detail?: string | undefined;
  readonly danger?: boolean;
  readonly primary?: boolean;
  readonly picked?: boolean;
  /** Its letter where the rows show only the pick (its place among the answers offered); null
   * for an answer that had none (a dismiss): a check instead. */
  readonly letter?: string | null;
}

export function ChoiceRows({
  rows,
  open,
  disabled,
  label,
  onPick,
}: {
  readonly rows: readonly ChoiceRow[];
  readonly open: boolean;
  readonly disabled?: boolean;
  readonly label?: string;
  readonly onPick: (row: ChoiceRow) => void;
}) {
  const { t } = useTranslation();
  if (rows.length === 0) return null;
  return (
    <div className="choice__rows" role="group" aria-label={label ?? t("mates:answers")}>
      {rows.map((row, index) => {
        const letter = row.letter === undefined ? LETTERS[index] : row.letter;
        return (
          <button
            key={row.id}
            type="button"
            className={row.danger ? "choice__row choice__row--danger" : "choice__row"}
            data-picked={row.picked || undefined}
            data-primary={(open && row.primary) || undefined}
            aria-pressed={row.picked}
            disabled={!open || disabled}
            onClick={() => onPick(row)}
          >
            <span className="choice__letter" aria-hidden>
              {letter ?? <Icon name="check" size="xs" />}
            </span>
            <span className="choice__text">
              <span className="choice__label">{row.label}</span>
              {row.detail ? <span className="choice__sub">{row.detail}</span> : null}
            </span>
          </button>
        );
      })}
    </div>
  );
}

/** Answer buttons side by side: primary only when the answer is, a danger one red. */
export function Pair({
  buttons,
  disabled,
  onPick,
}: {
  readonly buttons: readonly ChoiceRow[];
  readonly disabled?: boolean;
  readonly onPick: (row: ChoiceRow) => void;
}) {
  const { t } = useTranslation();
  return (
    <div className="choice__pair" role="group" aria-label={t("mates:answers")}>
      {buttons.map((button) => (
        <CapsuleButton
          key={button.id}
          kind={button.primary ? "primary" : button.danger ? "danger" : "normal"}
          disabled={disabled}
          title={button.detail}
          onClick={() => onPick(button)}
        >
          {button.label}
        </CapsuleButton>
      ))}
    </div>
  );
}

const CODE = /`([^`\n]+)`/g;
const STRONG = /\*\*([^*\n]+)\*\*/g;

function Emphasis({ text }: { readonly text: string }) {
  const parts = text.split(STRONG);
  if (parts.length === 1) return <>{text}</>;
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          // oxlint-disable-next-line react/no-array-index-key -- positional text parts
          <strong key={index}>{part}</strong>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- positional text parts
          <Fragment key={index}>{part}</Fragment>
        ),
      )}
    </>
  );
}

export function InlineText({ text }: { readonly text: string }) {
  const parts = text.split(CODE);
  return (
    <>
      {parts.map((part, index) =>
        index % 2 === 1 ? (
          // oxlint-disable-next-line react/no-array-index-key -- positional text parts
          <code key={index} className="inline-code">
            {part}
          </code>
        ) : (
          // oxlint-disable-next-line react/no-array-index-key -- positional text parts
          <Emphasis key={index} text={part} />
        ),
      )}
    </>
  );
}
