import { useState } from "react";
import { X } from "lucide-react";
import { useI18n } from "../i18n";

interface EmojiOption {
  emoji: string;
  keywords: string;
}

const EMOJI_OPTIONS: EmojiOption[] = [
  // Einkauf & Finanzen
  { emoji: "🛒", keywords: "einkaufswagen artikel shoppen kaufen warenkorb cart" },
  { emoji: "📦", keywords: "paket artikel produkt box lieferung" },
  { emoji: "🏪", keywords: "verkaeufer shop laden geschaeft haendler markt store" },
  { emoji: "💶", keywords: "euro preis geld kosten bezahlung" },
  { emoji: "🏷️", keywords: "preis schild tag typ etikett label" },
  { emoji: "🧾", keywords: "rechnung beleg quittung bon kassenbon" },
  { emoji: "💳", keywords: "karte kreditkarte bank zahlung" },
  { emoji: "🎁", keywords: "geschenk wunschliste" },
  // Objekte & Alltag
  { emoji: "📄", keywords: "dokument notiz seite text datei" },
  { emoji: "🐕", keywords: "hund haustier tier dog" },
  { emoji: "🐈", keywords: "katze haustier tier" },
  { emoji: "🏠", keywords: "haus wohnung zuhause immobilie ort" },
  { emoji: "🚗", keywords: "auto fahrzeug pkw kfz" },
  { emoji: "🚲", keywords: "fahrrad rad bike" },
  { emoji: "🌿", keywords: "pflanze garten natur blume" },
  { emoji: "🧰", keywords: "werkzeug geraet technik reparatur" },
  { emoji: "💻", keywords: "computer laptop technik geraet pc" },
  { emoji: "📱", keywords: "handy smartphone telefon" },
  // Gesundheit & Tracking
  { emoji: "⚖️", keywords: "gewicht waage masse kg" },
  { emoji: "🥣", keywords: "futter essen nahrung schuessel" },
  { emoji: "💊", keywords: "medikament tablette gesundheit arznei" },
  { emoji: "🩺", keywords: "arzt tierarzt medizin gesundheit" },
  { emoji: "🏥", keywords: "praxis krankenhaus klinik tierarzt" },
  { emoji: "🌡️", keywords: "temperatur fieber wetter grad" },
  { emoji: "🏋️", keywords: "training sport fitness gym" },
  { emoji: "🚶", keywords: "gassi spaziergang laufen schritte" },
  // Wissen & Organisation
  { emoji: "📚", keywords: "buch buecher lesen wissen bibliothek" },
  { emoji: "👤", keywords: "person kontakt mensch kunde" },
  { emoji: "🏢", keywords: "firma unternehmen buero anbieter" },
  { emoji: "📍", keywords: "ort adresse standort platz" },
  { emoji: "⚡", keywords: "energie strom zaehler eigenschaft schnell" },
  { emoji: "📅", keywords: "datum termin kalender ereignis" },
  { emoji: "🔗", keywords: "link website url verknuepfung" },
  { emoji: "⭐", keywords: "favorit stern wichtig bewertung" },
  { emoji: "📏", keywords: "mass groesse laenge wert" },
  { emoji: "🔧", keywords: "wartung einstellung service" },
];

interface EmojiPickerProps {
  id?: string;
  value: string;
  onChange: (emoji: string) => void;
  onPick?: (emoji: string) => void;
  autoFocusFilter?: boolean;
}

export function EmojiPicker({
  id,
  value,
  onChange,
  onPick,
  autoFocusFilter = false,
}: EmojiPickerProps) {
  const { tx } = useI18n();
  const [filter, setFilter] = useState("");
  const q = filter.trim().toLowerCase();
  const visible = q
    ? EMOJI_OPTIONS.filter(
        (opt) => opt.emoji.includes(q) || opt.keywords.includes(q),
      )
    : EMOJI_OPTIONS;

  return (
    <div className="emoji-picker">
      <div className="emoji-picker-top">
        <input
          id={id}
          className="input"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          style={{ inlineSize: "54px", textAlign: "center", fontSize: "1.1rem" }}
          aria-label={tx("Eigenes Icon eingeben", "Enter custom icon")}
        />
        <div className="filter-search" style={{ flex: 1, minInlineSize: "150px" }}>
          <input
            className="input"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Escape" && filter) {
                e.preventDefault();
                e.stopPropagation();
                setFilter("");
              }
            }}
            placeholder={tx("Icon filtern (z. B. hund, kalender, einkauf)…", "Filter icons (e.g. dog, calendar, cart)…")}
            style={{ inlineSize: "100%", paddingInlineEnd: filter ? "2rem" : undefined }}
            aria-label={tx("Icons filtern", "Filter icons")}
            autoFocus={autoFocusFilter}
          />
          {filter && (
            <button
              type="button"
              className="search-clear-btn"
              aria-label={tx("Icon-Filter leeren", "Clear icon filter")}
              onClick={() => setFilter("")}
            >
              <X size={13} />
            </button>
          )}
        </div>
      </div>
      <div className="emoji-picker-grid">
        {visible.length === 0 ? (
          <span style={{ fontSize: "0.78rem", color: "var(--text-faint)" }}>
            {tx(
              "Kein Vorschlag — tippe links einfach ein beliebiges Emoji ein.",
              "No match — just type any emoji on the left.",
            )}
          </span>
        ) : (
          visible.map((opt) => (
            <button
              key={opt.emoji}
              type="button"
              className="emoji-btn"
              data-active={value === opt.emoji}
              title={opt.keywords.split(" ").slice(0, 3).join(", ")}
              onClick={() => {
                onChange(opt.emoji);
                onPick?.(opt.emoji);
              }}
            >
              {opt.emoji}
            </button>
          ))
        )}
      </div>
    </div>
  );
}
