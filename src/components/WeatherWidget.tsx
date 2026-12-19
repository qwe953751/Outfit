import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronDown,
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSnow,
  CloudSun,
  Droplets,
  Loader2,
  LocateFixed,
  MapPin,
  Search,
  Sun,
  X,
} from 'lucide-react';
import { WeatherData } from '../types';
import {
  CITY_PRESETS,
  CityPreset,
  CitySearchResult,
  describeWeatherCode,
  getWeatherStylingHint,
  searchCities,
} from '../utils/weather';

interface WeatherWidgetProps {
  weather: WeatherData;
  loading: boolean;
  geoError: string | null;
  onRequestGeolocation: () => void;
  onSelectCity: (city: { name: string; region?: string; lat: number; lon: number; fallbackPreset?: CityPreset }) => void;
}

const WeatherIcon: React.FC<{ code: number; className?: string }> = ({ code, className }) => {
  const { kind } = describeWeatherCode(code);
  switch (kind) {
    case 'sun':
      return <Sun className={className} />;
    case 'partly':
      return <CloudSun className={className} />;
    case 'rain':
      return <CloudRain className={className} />;
    case 'storm':
      return <CloudLightning className={className} />;
    case 'snow':
      return <CloudSnow className={className} />;
    default:
      return <Cloud className={className} />;
  }
};

export const WeatherWidget: React.FC<WeatherWidgetProps> = ({
  weather,
  loading,
  geoError,
  onRequestGeolocation,
  onSelectCity,
}) => {
  const [open, setOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<CitySearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const handleOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    if (open) document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [open]);

  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = setTimeout(async () => {
      const results = await searchCities(q);
      if (!cancelled) {
        setSearchResults(results);
        setSearching(false);
      }
    }, 260);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [searchQuery]);

  const hint = getWeatherStylingHint(weather);

  return (
    <div ref={containerRef} className="relative">
      {/* Compact Editorial Trigger Pill */}
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="ui-pill flex items-center gap-2 border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1 text-xs transition hover:border-[var(--accent)]"
        title="自動定位天氣或指定城市"
      >
        {loading ? (
          <Loader2 className="h-3.5 w-3.5 animate-spin text-[var(--accent)]" />
        ) : weather.source === 'geolocation' ? (
          <LocateFixed className="h-3.5 w-3.5 text-[var(--accent)]" />
        ) : (
          <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
        )}
        <span className="font-medium text-[var(--text-primary)]">{weather.cityName}</span>
        <span className="text-[var(--border-strong)]">·</span>
        <WeatherIcon code={weather.weatherCode} className="h-3.5 w-3.5 text-[var(--accent)]" />
        <span className="ui-mono font-semibold text-[var(--text-primary)]">
          {weather.temperature}°C
        </span>
        <span className="hidden text-[11px] text-[var(--text-secondary)] sm:inline">
          {weather.source === 'fallback' ? '參考值' : weather.conditionLabel}
        </span>
        {weather.precipProb >= 30 && (
          <span className="ui-mono hidden items-center gap-0.5 text-[10px] text-[var(--accent)] md:inline-flex">
            <Droplets className="h-2.5 w-2.5" />
            {weather.precipProb}%
          </span>
        )}
        <ChevronDown className="h-3 w-3 text-[var(--text-muted)]" />
      </button>

      {/* Popover Panel */}
      {open && (
        <div className="ui-surface absolute left-0 top-full z-40 mt-2 w-[320px] max-w-[calc(100vw-1.5rem-env(safe-area-inset-left,0px)-env(safe-area-inset-right,0px))] p-4 shadow-[var(--shadow-float)] space-y-3.5 lg:left-auto lg:right-0">
          {/* Header & Current Summary */}
          <div className="close-header border-b border-[var(--border-subtle)] pb-3">
            <div className="close-header-body">
              <div className="flex items-center gap-1.5">
                <span className="ui-mono text-[10px] uppercase tracking-wider text-[var(--accent)]">
                  {weather.source === 'geolocation'
                    ? '已自動抓取裝置位置'
                    : weather.source === 'city'
                      ? '指定城市即時天氣'
                      : '參考值，不是即時天氣'}
                </span>
                <span className="ui-mono text-[10px] text-[var(--text-muted)]">
                  {weather.source !== 'fallback' && weather.updatedAt}
                </span>
              </div>
              <div className="mt-1 flex items-baseline gap-2">
                <span className="ui-display text-2xl font-semibold">{weather.cityName}</span>
                <span className="ui-mono text-lg font-semibold text-[var(--accent)]">
                  {weather.temperature}°C
                </span>
                <span className="text-xs text-[var(--text-secondary)]">
                  {weather.conditionLabel}
                </span>
              </div>
              <div className="mt-1 flex flex-wrap gap-2 ui-mono text-[10px] text-[var(--text-muted)]">
                <span>體感 {weather.apparentTemp}°C</span>
                {weather.tempMin !== undefined && weather.tempMax !== undefined && (
                  <span>
                    {weather.tempMin}°–{weather.tempMax}°C
                  </span>
                )}
                <span>降雨 {weather.precipProb}%</span>
              </div>
            </div>
            <button
              type="button"
              onClick={() => setOpen(false)}
              aria-label="關閉"
              className="close-icon-btn"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          {/* Styling Tip */}
          <div className="rounded bg-[var(--bg-canvas)] px-2.5 py-2 text-[11px] leading-relaxed text-[var(--text-secondary)]">
            {hint}
          </div>

          {/* One-click Device Geolocation */}
          <button
            type="button"
            onClick={() => {
              onRequestGeolocation();
            }}
            disabled={loading}
            className="ui-accent-btn flex w-full items-center justify-center gap-1.5 py-2 text-xs font-semibold disabled:opacity-60"
          >
            {loading ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <LocateFixed className="h-3.5 w-3.5" />
            )}
            <span>自動抓取裝置目前位置天氣</span>
          </button>

          {geoError && (
            <div className="ui-warn-soft px-2.5 py-1.5 text-[11px]">{geoError}</div>
          )}

          {/* City Search */}
          <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
            <div className="text-[11px] font-medium text-[var(--text-muted)]">
              或搜尋並指定城市（支援台灣與全球城市）
            </div>
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="輸入城市名稱（例：台中、東京、Kyoto）..."
                className="ui-pill w-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pl-8 pr-7 text-xs focus:border-[var(--accent)] focus:outline-none"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="清除搜尋"
                  className="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--text-muted)]"
                >
                  <X className="h-3.5 w-3.5" />
                </button>
              )}
            </div>

            {searching && (
              <div className="flex items-center gap-1.5 py-1 text-[11px] text-[var(--text-muted)]">
                <Loader2 className="h-3 w-3 animate-spin" />
                <span>搜尋城市中...</span>
              </div>
            )}

            {searchResults.length > 0 && (
              <div className="max-h-36 overflow-y-auto border border-[var(--border-subtle)] bg-[var(--bg-canvas)] divide-y divide-[var(--border-subtle)]">
                {searchResults.map((r, i) => (
                  <button
                    key={`${r.name}-${i}`}
                    type="button"
                    onClick={() => {
                      onSelectCity({ name: r.name, region: r.region, lat: r.lat, lon: r.lon });
                      setSearchQuery('');
                      setOpen(false);
                    }}
                    className="flex w-full items-center justify-between px-2.5 py-1.5 text-left text-xs hover:bg-[var(--bg-surface)]"
                  >
                    <span className="font-medium text-[var(--text-primary)]">{r.name}</span>
                    <span className="text-[10px] text-[var(--text-muted)]">{r.region}</span>
                  </button>
                ))}
              </div>
            )}

            {/* Quick Presets */}
            <div className="flex flex-wrap gap-1 pt-0.5">
              {CITY_PRESETS.map((preset) => {
                const active = weather.cityName === preset.name && weather.source !== 'geolocation';
                return (
                  <button
                    key={preset.name}
                    type="button"
                    onClick={() => {
                      onSelectCity({
                        name: preset.name,
                        region: preset.region,
                        lat: preset.lat,
                        lon: preset.lon,
                        fallbackPreset: preset,
                      });
                      setOpen(false);
                    }}
                    className={`ui-pill px-2 py-0.5 text-[11px] transition ${
                      active
                        ? 'ui-accent-btn font-semibold'
                        : 'border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--accent)]'
                    }`}
                  >
                    {preset.name}
                  </button>
                );
              })}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
