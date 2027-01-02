import { useI18n } from "../i18n";

interface RatingStarsInputProps {
  value: number | null;
  onChange: (next: number) => void;
  compact?: boolean;
  ariaLabel?: string;
}

export function RatingStarsInput({
  value,
  onChange,
  compact = false,
  ariaLabel,
}: RatingStarsInputProps) {
  const { tx } = useI18n();
  const current = value !== null && Number.isFinite(value) ? Math.round(value) : 0;

  return (
    <div
      className={compact ? "rating-stars-input rating-stars-compact" : "rating-stars-input"}
      role="radiogroup"
      aria-label={ariaLabel ?? tx("Bewertung", "Rating")}
    >
      {[1, 2, 3, 4, 5].map((star) => {
        const active = star <= current;
        return (
          <button
            key={star}
            type="button"
            role="radio"
            aria-checked={star === current}
            className={active ? "rating-star-btn is-active" : "rating-star-btn"}
            onClick={() => onChange(star)}
            title={tx(`${star} von 5 Sternen`, `${star} of 5 stars`)}
          >
            {active ? "★" : "☆"}
          </button>
        );
      })}
      {current > 0 && <span className="rating-star-num">{current}/5</span>}
    </div>
  );
}
