import { useCallback, useEffect, useMemo, useState } from "react";
import {
  BarChart3,
  Check,
  CheckCircle2,
  CloudRain,
  CloudSun,
  Droplets,
  Loader2,
  MapPin,
  RefreshCw,
  Save,
  Sun,
  Wind,
  XCircle,
} from "lucide-react";
import { api } from "../api";
import { useI18n } from "../i18n";
import type {
  WeatherAccuracyResponse,
  WeatherComparisonItem,
  WeatherDayResponse,
  WeatherHourPoint,
} from "../types";

const WMO_TABLE: Record<number, { icon: string; de: string; en: string }> = {
  0: { icon: "☀️", de: "Klar", en: "Clear" },
  1: { icon: "🌤️", de: "Überwiegend klar", en: "Mainly clear" },
  2: { icon: "⛅", de: "Teils bewölkt", en: "Partly cloudy" },
  3: { icon: "☁️", de: "Bedeckt", en: "Overcast" },
  45: { icon: "🌫️", de: "Nebel", en: "Fog" },
  48: { icon: "🌫️", de: "Reifnebel", en: "Rime fog" },
  51: { icon: "🌦️", de: "Leichter Niesel", en: "Light drizzle" },
  53: { icon: "🌦️", de: "Nieselregen", en: "Drizzle" },
  55: { icon: "🌧️", de: "Starker Niesel", en: "Heavy drizzle" },
  56: { icon: "🌧️", de: "Gefrierender Niesel", en: "Freezing drizzle" },
  57: { icon: "🌧️", de: "Gefrierender Niesel", en: "Freezing drizzle" },
  61: { icon: "🌦️", de: "Leichter Regen", en: "Light rain" },
  63: { icon: "🌧️", de: "Regen", en: "Rain" },
  65: { icon: "🌧️", de: "Starker Regen", en: "Heavy rain" },
  66: { icon: "🌧️", de: "Gefrierender Regen", en: "Freezing rain" },
  67: { icon: "🌧️", de: "Gefrierender Regen", en: "Freezing rain" },
  71: { icon: "🌨️", de: "Leichter Schnee", en: "Light snow" },
  73: { icon: "🌨️", de: "Schneefall", en: "Snow" },
  75: { icon: "❄️", de: "Starker Schnee", en: "Heavy snow" },
  77: { icon: "🌨️", de: "Schneegriesel", en: "Snow grains" },
  80: { icon: "🌦️", de: "Leichte Schauer", en: "Light showers" },
  81: { icon: "🌧️", de: "Schauer", en: "Showers" },
  82: { icon: "⛈️", de: "Heftige Schauer", en: "Violent showers" },
  85: { icon: "🌨️", de: "Schneeschauer", en: "Snow showers" },
  86: { icon: "❄️", de: "Starke Schneeschauer", en: "Heavy snow showers" },
  95: { icon: "⛈️", de: "Gewitter", en: "Thunderstorm" },
  96: { icon: "⛈️", de: "Gewitter + Hagel", en: "Thunderstorm + hail" },
  99: { icon: "⛈️", de: "Schweres Gewitter", en: "Severe thunderstorm" },
};

export function describeWmo(code: number | null | undefined, locale: "de" | "en") {
  if (code === null || code === undefined) {
    return { icon: "🌡️", label: locale === "de" ? "Wetter" : "Weather" };
  }
  const hit = WMO_TABLE[Math.round(code)];
  if (!hit) return { icon: "🌡️", label: locale === "de" ? "Wetter" : "Weather" };
  return { icon: hit.icon, label: locale === "de" ? hit.de : hit.en };
}

function fmtTemp(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return `${v.toFixed(1).replace(".", ",")} °C`;
}

function fmtDelta(v: number | null | undefined, unit: string): string {
  if (v === null || v === undefined) return "—";
  const sign = v > 0 ? "+" : "";
  return `${sign}${v.toFixed(1).replace(".", ",")} ${unit}`;
}

function fmtMm(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return `${v.toFixed(1).replace(".", ",")} mm`;
}

function leadLabel(leadDays: number, tx: (de: string, en: string) => string): string {
  if (leadDays === 0) return tx("Morgens (+0d)", "Morning (+0d)");
  if (leadDays === 1) return tx("1 Tag vorher", "1 day ahead");
  return tx(`${leadDays} Tage vorher`, `${leadDays} days ahead`);
}

function windBadgeText(severity: number, tx: (de: string, en: string) => string): { label: string; tone: "ok" | "warn" | "high" } {
  if (severity >= 2) return { label: tx("Windig", "Windy"), tone: "high" };
  if (severity === 1) return { label: tx("Böig", "Breezy"), tone: "warn" };
  return { label: tx("Windarm", "Calm"), tone: "ok" };
}

// Lightweight hook for EntityView tab badge & compact banner
export function useJournalWeatherMeta(dayKey: string | null) {
  const [data, setData] = useState<WeatherDayResponse | null>(null);
  const [loading, setLoading] = useState(false);

  const refresh = useCallback(async () => {
    if (!dayKey) {
      setData(null);
      return;
    }
    setLoading(true);
    try {
      const res = await api.getWeatherDay(dayKey);
      setData(res);
    } catch {
      setData(null);
    } finally {
      setLoading(false);
    }
  }, [dayKey]);

  useEffect(() => {
    refresh().catch(() => {});
  }, [refresh]);

  useEffect(() => {
    const onChanged = () => {
      refresh().catch(() => {});
    };
    window.addEventListener("seshat:weather-settings-changed", onChanged);
    return () => window.removeEventListener("seshat:weather-settings-changed", onChanged);
  }, [refresh]);

  return { data, loading, refresh };
}

interface JournalWeatherBannerProps {
  data: WeatherDayResponse | null;
  onOpenWeatherTab: () => void;
}

/** Compact one-line weather & live rain-radar banner shown inside daily Journal notes. */
export function JournalWeatherBanner({ data, onOpenWeatherTab }: JournalWeatherBannerProps) {
  const { locale, tx } = useI18n();
  if (!data || !data.configured || !data.enabled) return null;

  const summary =
    data.dayKind === "past"
      ? data.actual
      : data.liveForecast;
  const wmo = describeWmo(summary?.weatherCode, locale);
  const alert = data.rainAlert;
  const hasRainBanner = alert && alert.status !== "dry";
  const comp1 = data.comparisons.find((c) => c.leadDays === 1) ?? data.comparisons[0];

  if (!summary && !alert) return null;

  return (
    <button
      type="button"
      className="journal-weather-strip"
      data-rain-status={alert?.status ?? "none"}
      onClick={onOpenWeatherTab}
      title={tx("Wetter-Details & Prognose-Abgleich öffnen", "Open weather details & forecast comparison")}
    >
      <span className="journal-weather-strip-main">
        <span className="journal-weather-strip-icon">{wmo.icon}</span>
        {summary && (
          <span className="journal-weather-strip-temp">
            {summary.tempMin !== null && summary.tempMax !== null
              ? `${summary.tempMin.toFixed(0)}° / ${summary.tempMax.toFixed(0)}°C`
              : fmtTemp(summary.tempMax)}
          </span>
        )}
        {summary?.precipSum !== null && summary?.precipSum !== undefined && (
          <span className="journal-weather-strip-chip">
            <Droplets size={12} /> {fmtMm(summary.precipSum)}
          </span>
        )}
        {hasRainBanner && alert && (
          <span className="journal-weather-rain-pill" data-status={alert.status}>
            <CloudRain size={12} />
            <span>{locale === "de" ? alert.headlineDe : alert.headlineEn}</span>
          </span>
        )}
        {!hasRainBanner && alert && data.dayKind === "today" && (
          <span className="journal-weather-dry-pill">
            {locale === "de" ? alert.headlineDe : alert.headlineEn}
          </span>
        )}
        {data.dayKind === "past" && comp1 && (
          <span className="journal-weather-delta-pill">
            {tx("Prognose", "Forecast")} ({comp1.leadDays}d): Δ {fmtDelta(comp1.deltaTempMax, "°C")}{" "}
            {comp1.rainHit ? "✅" : "❌"}
          </span>
        )}
      </span>
      <span className="journal-weather-strip-loc">
        {data.locationName || tx("Wetter", "Weather")}
      </span>
    </button>
  );
}

interface JournalWeatherPanelProps {
  dayKey: string;
  data: WeatherDayResponse | null;
  loading: boolean;
  onRefresh: () => Promise<void>;
  onJournalFactsWritten?: () => void;
}

export function JournalWeatherPanel({
  dayKey,
  data,
  loading,
  onRefresh,
  onJournalFactsWritten,
}: JournalWeatherPanelProps) {
  const { locale, tx } = useI18n();
  const [syncing, setSyncing] = useState(false);
  const [writingFacts, setWritingFacts] = useState(false);
  const [factsMessage, setFactsMessage] = useState<string | null>(null);
  const [showHours, setShowHours] = useState(false);
  const [showAccuracy, setShowAccuracy] = useState(false);
  const [accDays, setAccDays] = useState<7 | 30 | 90>(30);
  const [accuracy, setAccuracy] = useState<WeatherAccuracyResponse | null>(null);
  const [loadingAcc, setLoadingAcc] = useState(false);
  const [selectedLead, setSelectedLead] = useState<number | null>(null);

  const loadAccuracy = useCallback(async (days: number) => {
    setLoadingAcc(true);
    try {
      const res = await api.getWeatherAccuracy(days);
      setAccuracy(res);
    } catch {
      setAccuracy(null);
    } finally {
      setLoadingAcc(false);
    }
  }, []);

  useEffect(() => {
    if (showAccuracy) {
      loadAccuracy(accDays).catch(() => {});
    }
  }, [showAccuracy, accDays, loadAccuracy]);

  const activeComparison: WeatherComparisonItem | null = useMemo(() => {
    if (!data?.comparisons.length) return null;
    if (selectedLead !== null) {
      const hit = data.comparisons.find((c) => c.leadDays === selectedLead);
      if (hit) return hit;
    }
    return data.comparisons.find((c) => c.leadDays === 1) ?? data.comparisons[0];
  }, [data?.comparisons, selectedLead]);

  const handleSyncNow = async () => {
    setSyncing(true);
    setFactsMessage(null);
    try {
      await api.syncWeatherNow();
      await onRefresh();
      if (showAccuracy) await loadAccuracy(accDays);
    } catch (err) {
      setFactsMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setSyncing(false);
    }
  };

  const handleWriteFacts = async () => {
    setWritingFacts(true);
    setFactsMessage(null);
    try {
      await api.writeWeatherDayFacts(dayKey);
      setFactsMessage(tx("Ist-Wetter als Journal-Facts gespeichert.", "Actual weather saved as journal facts."));
      await onRefresh();
      onJournalFactsWritten?.();
    } catch (err) {
      setFactsMessage(err instanceof Error ? err.message : String(err));
    } finally {
      setWritingFacts(false);
    }
  };

  if (loading && !data) {
    return (
      <div className="empty-state">
        <Loader2 size={18} className="spin" /> {tx("Lade Wetterdaten…", "Loading weather data…")}
      </div>
    );
  }

  if (!data || !data.configured || !data.enabled) {
    return (
      <div className="empty-state">
        {tx(
          "Wetter ist noch nicht aktiviert. Konfiguriere deinen Standort unter Einstellungen → Wetter.",
          "Weather is not enabled yet. Configure your location under Settings → Weather.",
        )}
      </div>
    );
  }

  const forecast = data.liveForecast;
  const actual = data.actual;
  const alert = data.rainAlert;
  const primaryWmo = describeWmo(
    data.dayKind === "past" ? actual?.weatherCode : forecast?.weatherCode,
    locale,
  );
  const hoursToDisplay: WeatherHourPoint[] =
    data.dayKind === "past"
      ? actual?.hours ?? []
      : forecast?.hours ?? [];
  const windInfo = forecast ? windBadgeText(forecast.windSeverity, tx) : null;

  return (
    <div className="journal-weather-panel">
      {/* Header */}
      <div className="journal-weather-head">
        <div className="journal-weather-head-left">
          <span className="journal-weather-hero-icon">{primaryWmo.icon}</span>
          <div>
            <div className="journal-weather-title">
              <strong>{data.locationName || tx("Standort", "Location")}</strong>
              <span className="journal-weather-date-badge">{data.date}</span>
              {forecast && <span className="mode-badge">{forecast.model}</span>}
            </div>
            <div className="journal-weather-sub">
              <span>{primaryWmo.label}</span>
              {data.stationName && (
                <span>
                  {" · "}
                  <MapPin size={11} style={{ verticalAlign: "-1px" }} />{" "}
                  {data.stationName.startsWith("Open-Meteo") ? data.stationName : `DWD: ${data.stationName}`}
                </span>
              )}
            </div>
          </div>
        </div>
        <div className="journal-weather-head-actions">
          <button
            type="button"
            className="btn btn-sm"
            disabled={syncing || loading}
            onClick={() => handleSyncNow().catch(() => {})}
            title={tx("Vorhersage-Snapshots & DWD-Messwerte aktualisieren", "Refresh forecast snapshots & DWD measurements")}
          >
            {syncing || loading ? <Loader2 size={13} className="spin" /> : <RefreshCw size={13} />}
            <span>{tx("Aktualisieren", "Refresh")}</span>
          </button>
          <button
            type="button"
            className={showAccuracy ? "btn btn-sm btn-primary" : "btn btn-sm"}
            onClick={() => setShowAccuracy((v) => !v)}
          >
            <BarChart3 size={13} />
            <span>{tx("Prognose-Güte", "Accuracy")}</span>
          </button>
        </div>
      </div>

      {data.error && (
        <div className="sync-banner" data-kind="err">
          <span>{data.error}</span>
        </div>
      )}

      {/* Live DWD RADVOR Rain Alert Banner (Today) */}
      {alert && (
        <div className="journal-weather-alert" data-status={alert.status}>
          <div className="journal-weather-alert-head">
            <CloudRain size={16} />
            <strong>{locale === "de" ? alert.headlineDe : alert.headlineEn}</strong>
            <span className="mode-badge">
              {alert.source === "radvor"
                ? "DWD RADVOR (5 min)"
                : alert.source === "minutely15"
                  ? "Open-Meteo (15 min)"
                  : tx("Stundenprognose", "Hourly forecast")}
            </span>
          </div>
          <div className="journal-weather-alert-detail">
            {locale === "de" ? alert.detailDe : alert.detailEn}
          </div>
          {alert.steps.length > 0 && (
            <div className="journal-weather-radvor-bars" aria-label={tx("DWD 5-Minuten-Regenradar", "DWD 5-minute rain radar")}>
              {alert.steps.slice(0, 24).map((step, i) => {
                const rate = step.precipRateMmh;
                const heightPct = rate <= 0 ? 4 : Math.min(100, Math.max(18, (rate / 6) * 100));
                return (
                  <div
                    key={`${step.timestamp}-${i}`}
                    className="journal-weather-radvor-bar-col"
                    title={`${step.timestamp.slice(11, 16)}: ${rate.toFixed(1)} mm/h (${step.coverage15km.toFixed(0)}% im 15km-Umkreis)`}
                  >
                    <div
                      className="journal-weather-radvor-bar"
                      data-wet={rate >= 0.2}
                      style={{ blockSize: `${heightPct}%` }}
                    />
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Summary KPI Cards */}
      <div className="journal-weather-kpis">
        {data.dayKind !== "past" && forecast && (
          <>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">{tx("Temperatur", "Temperature")}</span>
              <strong className="journal-weather-kpi-val">
                {fmtTemp(forecast.tempMin)} – {fmtTemp(forecast.tempMax)}
              </strong>
              {actual && actual.tempMax !== null && (
                <span className="journal-weather-kpi-sub">
                  {tx("Gemessen bisher:", "Measured so far:")} {fmtTemp(actual.tempMin)} – {fmtTemp(actual.tempMax)}
                </span>
              )}
            </div>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">
                <Droplets size={12} /> {tx("Niederschlag", "Precipitation")}
              </span>
              <strong className="journal-weather-kpi-val">{fmtMm(forecast.precipSum)}</strong>
              <span className="journal-weather-kpi-sub">
                {forecast.precipProbMax !== null
                  ? tx(`max. ${Math.round(forecast.precipProbMax)} % Wahrsch.`, `max ${Math.round(forecast.precipProbMax)}% prob.`)
                  : "—"}
              </span>
            </div>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">
                <Wind size={12} /> {tx("Wind & Böen", "Wind & Gusts")}
              </span>
              <strong className="journal-weather-kpi-val">
                {forecast.windMax !== null ? `${forecast.windMax.toFixed(0)} km/h` : "—"}
                {forecast.gustMax !== null ? ` (${forecast.gustMax.toFixed(0)})` : ""}
              </strong>
              {windInfo && (
                <span className="journal-weather-wind-tag" data-tone={windInfo.tone}>
                  {windInfo.label}
                </span>
              )}
            </div>
            {forecast.uvMax !== null && (
              <div className="journal-weather-kpi">
                <span className="journal-weather-kpi-label">
                  <Sun size={12} /> UV-Index
                </span>
                <strong className="journal-weather-kpi-val">{forecast.uvMax.toFixed(1)}</strong>
                <span className="journal-weather-kpi-sub">
                  {forecast.uvMax >= 6
                    ? tx("Sonnenschutz sinnvoll", "Sun protection advised")
                    : forecast.uvMax >= 3
                      ? tx("Mäßig", "Moderate")
                      : tx("Niedrig", "Low")}
                </span>
              </div>
            )}
          </>
        )}

        {data.dayKind === "past" && actual && (
          <>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">{tx("Tatsächlich (Gemessen)", "Actual (Observed)")}</span>
              <strong className="journal-weather-kpi-val">
                {fmtTemp(actual.tempMin)} – {fmtTemp(actual.tempMax)}
              </strong>
              <span className="journal-weather-kpi-sub">
                {actual.tempAvg !== null ? tx(`Ø ${fmtTemp(actual.tempAvg)}`, `Avg ${fmtTemp(actual.tempAvg)}`) : ""}
              </span>
            </div>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">
                <Droplets size={12} /> {tx("Niederschlag (Ist)", "Precip (Actual)")}
              </span>
              <strong className="journal-weather-kpi-val">{fmtMm(actual.precipSum)}</strong>
              <span className="journal-weather-kpi-sub">
                {(actual.precipSum ?? 0) >= 0.3 ? tx("Regentag", "Rainy day") : tx("Trocken", "Dry")}
              </span>
            </div>
            <div className="journal-weather-kpi">
              <span className="journal-weather-kpi-label">
                <Wind size={12} /> {tx("Max. Wind (Ist)", "Max Wind (Actual)")}
              </span>
              <strong className="journal-weather-kpi-val">
                {actual.windMax !== null ? `${actual.windMax.toFixed(0)} km/h` : "—"}
              </strong>
              {actual.cloudAvg !== null && (
                <span className="journal-weather-kpi-sub">
                  {tx(`Ø ${Math.round(actual.cloudAvg)} % Wolken`, `Avg ${Math.round(actual.cloudAvg)}% clouds`)}
                </span>
              )}
            </div>
            <div className="journal-weather-kpi journal-weather-kpi-action">
              <span className="journal-weather-kpi-label">{tx("Journal-Facts", "Journal Facts")}</span>
              {actual.journalFactsWrittenAt ? (
                <span className="journal-weather-facts-done">
                  <Check size={14} /> {tx("Gespeichert", "Saved")}
                </span>
              ) : (
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={writingFacts}
                  onClick={() => handleWriteFacts().catch(() => {})}
                >
                  {writingFacts ? <Loader2 size={13} className="spin" /> : <Save size={13} />}
                  <span>{tx("Als Facts speichern", "Save as facts")}</span>
                </button>
              )}
            </div>
          </>
        )}
      </div>

      {factsMessage && (
        <div className="sync-banner" data-kind="ok">
          <span>{factsMessage}</span>
        </div>
      )}

      {/* Past Day: Forecast vs. Actual Comparison */}
      {data.dayKind === "past" && data.comparisons.length > 0 && activeComparison && (
        <div className="journal-weather-section">
          <div className="journal-weather-section-head">
            <h4>
              <CloudSun size={14} /> {tx("Abgleich: Vorhersage vs. Tatsächlich", "Comparison: Forecast vs. Actual")}
            </h4>
            <div className="journal-weather-lead-pills">
              {data.comparisons.map((c) => (
                <button
                  key={c.leadDays}
                  type="button"
                  className={activeComparison.leadDays === c.leadDays ? "pill pill-active" : "pill"}
                  onClick={() => setSelectedLead(c.leadDays)}
                >
                  {leadLabel(c.leadDays, tx)}
                </button>
              ))}
            </div>
          </div>

          <div className="journal-weather-compare-grid">
            <div className="journal-weather-compare-card">
              <span className="journal-weather-kpi-label">
                {tx("Prognose", "Forecast")} ({activeComparison.forecastDate} · {activeComparison.model})
              </span>
              <strong>
                {describeWmo(activeComparison.forecastWeatherCode, locale).icon}{" "}
                {fmtTemp(activeComparison.forecastTempMin)} – {fmtTemp(activeComparison.forecastTempMax)}
              </strong>
              <span className="journal-weather-kpi-sub">
                {tx("Regen angesagt:", "Rain forecast:")} {fmtMm(activeComparison.forecastPrecipSum)}
              </span>
            </div>
            <div className="journal-weather-compare-card">
              <span className="journal-weather-kpi-label">{tx("Abweichung (Ist − Prognose)", "Delta (Actual − Forecast)")}</span>
              <strong>
                Max {fmtDelta(activeComparison.deltaTempMax, "°C")} · Min {fmtDelta(activeComparison.deltaTempMin, "°C")}
              </strong>
              <span className="journal-weather-kpi-sub">
                {tx("Niederschlag:", "Precip:")} {fmtDelta(activeComparison.deltaPrecipMm, "mm")}
              </span>
            </div>
            <div className="journal-weather-compare-card">
              <span className="journal-weather-kpi-label">{tx("Regen-Treffer", "Rain accuracy")}</span>
              <strong className={activeComparison.rainHit ? "weather-hit-ok" : "weather-hit-miss"}>
                {activeComparison.rainHit ? (
                  <>
                    <CheckCircle2 size={15} /> {tx("Treffer", "Hit")}
                  </>
                ) : (
                  <>
                    <XCircle size={15} /> {tx("Daneben", "Miss")}
                  </>
                )}
              </strong>
              <span className="journal-weather-kpi-sub">
                {activeComparison.rainPredicted
                  ? tx("Regen erwartet", "Rain expected")
                  : tx("Trocken erwartet", "Dry expected")}{" "}
                →{" "}
                {activeComparison.rainActual
                  ? tx("hat geregnet", "rained")
                  : tx("blieb trocken", "stayed dry")}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* Forecast Evolution across earlier snapshots (Today / Future, or if multiple snapshots exist) */}
      {data.snapshots.length > 0 && (
        <div className="journal-weather-section">
          <div className="journal-weather-section-head">
            <h4>
              {tx("Prognose-Verlauf für diesen Tag", "Forecast history for this day")} ({data.snapshots.length})
            </h4>
          </div>
          <div className="journal-weather-table-wrap">
            <table className="journal-weather-table">
              <thead>
                <tr>
                  <th>{tx("Vorlauf", "Lead")}</th>
                  <th>{tx("Stand", "Captured")}</th>
                  <th>{tx("Modell", "Model")}</th>
                  <th>{tx("Temp Min / Max", "Temp Min / Max")}</th>
                  <th>{tx("Niederschlag", "Precip")}</th>
                  <th>{tx("Wind", "Wind")}</th>
                </tr>
              </thead>
              <tbody>
                {data.snapshots.map((s) => {
                  const sw = describeWmo(s.weatherCode, locale);
                  return (
                    <tr key={`${s.targetDate}-${s.forecastDate}`}>
                      <td>{leadLabel(s.leadDays, tx)}</td>
                      <td>{s.forecastDate}</td>
                      <td>{s.model}</td>
                      <td>
                        {sw.icon} {fmtTemp(s.tempMin)} – {fmtTemp(s.tempMax)}
                      </td>
                      <td>
                        {fmtMm(s.precipSum)}
                        {s.precipProbMax !== null ? ` (${Math.round(s.precipProbMax)}%)` : ""}
                      </td>
                      <td>{s.windMax !== null ? `${s.windMax.toFixed(0)} km/h` : "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Hourly Breakdown (collapsible) */}
      {hoursToDisplay.length > 0 && (
        <div className="journal-weather-section">
          <button
            type="button"
            className="btn btn-sm"
            onClick={() => setShowHours((v) => !v)}
          >
            {showHours
              ? tx("Stundenwerte ausblenden", "Hide hourly breakdown")
              : tx(`Stundenwerte anzeigen (${hoursToDisplay.length} Std.)`, `Show hourly breakdown (${hoursToDisplay.length}h)`)}
          </button>

          {showHours && (
            <div className="journal-weather-hours-grid">
              {hoursToDisplay.map((h) => {
                const hw = describeWmo(h.weatherCode, locale);
                return (
                  <div key={h.time} className="journal-weather-hour-cell">
                    <span className="journal-weather-hour-time">{h.time.slice(11, 16)}</span>
                    <span className="journal-weather-hour-icon" title={hw.label}>{hw.icon}</span>
                    <strong>{h.temp !== null ? `${h.temp.toFixed(0)}°` : "—"}</strong>
                    <span className="journal-weather-hour-rain">
                      {(h.precip ?? 0) > 0 ? `${h.precip!.toFixed(1)}mm` : "·"}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {/* Accuracy Overview (7 / 30 / 90 days) */}
      {showAccuracy && (
        <div className="journal-weather-section">
          <div className="journal-weather-section-head">
            <h4>
              <BarChart3 size={14} /> {tx("Prognose-Güte (Vorhersage vs. Tatsächlich)", "Forecast Accuracy (Forecast vs. Actual)")}
            </h4>
            <div className="journal-weather-lead-pills">
              {([7, 30, 90] as const).map((d) => (
                <button
                  key={d}
                  type="button"
                  className={accDays === d ? "pill pill-active" : "pill"}
                  onClick={() => setAccDays(d)}
                >
                  {d} {tx("Tage", "days")}
                </button>
              ))}
            </div>
          </div>

          {loadingAcc ? (
            <div className="empty-state">
              <Loader2 size={15} className="spin" /> {tx("Berechne Statistik…", "Computing stats…")}
            </div>
          ) : !accuracy || accuracy.byLead.length === 0 ? (
            <div className="empty-state">
              {tx(
                "Noch keine abgeschlossenen Tage mit gespeicherten Vorhersagen vorhanden. Ab morgen sammelt der Server täglich automatische Vergleichswerte.",
                "No completed days with saved forecasts yet. Starting tomorrow, the server automatically collects daily comparison data.",
              )}
            </div>
          ) : (
            <>
              <div className="journal-weather-table-wrap">
                <table className="journal-weather-table">
                  <thead>
                    <tr>
                      <th>{tx("Vorlaufzeit", "Lead time")}</th>
                      <th>{tx("Tage", "Days")}</th>
                      <th>{tx("Ø Abw. Max", "MAE Max")}</th>
                      <th>{tx("Bias Max", "Bias Max")}</th>
                      <th>{tx("Ø Abw. Min", "MAE Min")}</th>
                      <th>{tx("Ø Abw. Regen", "MAE Precip")}</th>
                      <th>{tx("Regen-Treffer", "Rain hits")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {accuracy.byLead.map((row) => (
                      <tr key={row.leadDays}>
                        <td>{leadLabel(row.leadDays, tx)}</td>
                        <td>{row.sampleCount}</td>
                        <td>± {fmtTemp(row.maeTempMax)}</td>
                        <td>{fmtDelta(row.biasTempMax, "°C")}</td>
                        <td>± {fmtTemp(row.maeTempMin)}</td>
                        <td>± {fmtMm(row.maePrecipMm)}</td>
                        <td>
                          {row.rainAccuracyPct !== null
                            ? `${row.rainAccuracyPct.toFixed(0)} % (${row.rainHits}/${row.rainTotal})`
                            : "—"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}
