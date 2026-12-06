import { WeatherData } from '../types';

export interface CityPreset {
  name: string;
  region: string;
  lat: number;
  lon: number;
  fallbackTemp: number;
  fallbackCode: number;
  fallbackPrecip: number;
}

export const CITY_PRESETS: CityPreset[] = [
  { name: '台北市', region: '台灣', lat: 25.033, lon: 121.5654, fallbackTemp: 21, fallbackCode: 2, fallbackPrecip: 20 },
  { name: '新北市', region: '台灣', lat: 25.012, lon: 121.465, fallbackTemp: 20, fallbackCode: 3, fallbackPrecip: 30 },
  { name: '桃園市', region: '台灣', lat: 24.9936, lon: 121.301, fallbackTemp: 19, fallbackCode: 2, fallbackPrecip: 25 },
  { name: '新竹市', region: '台灣', lat: 24.8138, lon: 120.9675, fallbackTemp: 20, fallbackCode: 2, fallbackPrecip: 15 },
  { name: '台中市', region: '台灣', lat: 24.1477, lon: 120.6736, fallbackTemp: 23, fallbackCode: 1, fallbackPrecip: 10 },
  { name: '台南市', region: '台灣', lat: 22.9999, lon: 120.2269, fallbackTemp: 25, fallbackCode: 0, fallbackPrecip: 5 },
  { name: '高雄市', region: '台灣', lat: 22.6273, lon: 120.3014, fallbackTemp: 26, fallbackCode: 1, fallbackPrecip: 10 },
  { name: '東京', region: '日本', lat: 35.6762, lon: 139.6503, fallbackTemp: 12, fallbackCode: 1, fallbackPrecip: 10 },
  { name: '大阪', region: '日本', lat: 34.6937, lon: 135.5023, fallbackTemp: 13, fallbackCode: 2, fallbackPrecip: 15 },
  { name: '首爾', region: '韓國', lat: 37.5665, lon: 126.978, fallbackTemp: 6, fallbackCode: 0, fallbackPrecip: 5 },
  { name: '倫敦', region: '英國', lat: 51.5074, lon: -0.1278, fallbackTemp: 9, fallbackCode: 61, fallbackPrecip: 65 },
  { name: '紐約', region: '美國', lat: 40.7128, lon: -74.006, fallbackTemp: 7, fallbackCode: 3, fallbackPrecip: 20 },
];

export function describeWeatherCode(code: number): {
  label: string;
  kind: 'sun' | 'partly' | 'cloud' | 'rain' | 'storm' | 'snow';
} {
  if (code === 0) return { label: '晴朗', kind: 'sun' };
  if (code === 1 || code === 2) return { label: '多雲時晴', kind: 'partly' };
  if (code === 3 || code === 45 || code === 48) return { label: '陰天多雲', kind: 'cloud' };
  if ((code >= 51 && code <= 67) || (code >= 80 && code <= 82)) {
    return { label: code >= 63 || code >= 81 ? '陣雨' : '細雨', kind: 'rain' };
  }
  if (code >= 71 && code <= 77) return { label: '降雪', kind: 'snow' };
  if (code >= 95) return { label: '雷雨', kind: 'storm' };
  return { label: '多雲', kind: 'partly' };
}

export function getWeatherStylingHint(weather: WeatherData): string {
  const { kind } = describeWeatherCode(weather.weatherCode);
  if (kind === 'rain' || kind === 'storm' || weather.precipProb >= 45) {
    return '降雨機率偏高，建議搭配防潑水外套與耐磨橡膠底鞋款。';
  }
  if (weather.temperature <= 14) {
    return '氣溫偏低，建議採用保暖內搭＋針織背心＋長版外套三層疊穿。';
  }
  if (weather.temperature <= 22) {
    return '微涼舒適，很適合短版結構外套或襯衫背心層次穿搭。';
  }
  return '偏暖天氣，建議選擇透氣重磅素 T 或單穿牛津襯衫保持俐落。';
}

function nowHHMM(): string {
  return new Date().toTimeString().slice(0, 5);
}

export function buildFallbackWeather(preset: CityPreset = CITY_PRESETS[0]): WeatherData {
  return {
    cityName: preset.name,
    region: preset.region,
    lat: preset.lat,
    lon: preset.lon,
    temperature: preset.fallbackTemp,
    apparentTemp: preset.fallbackTemp,
    tempMax: preset.fallbackTemp + 3,
    tempMin: preset.fallbackTemp - 4,
    precipProb: preset.fallbackPrecip,
    weatherCode: preset.fallbackCode,
    conditionLabel: describeWeatherCode(preset.fallbackCode).label,
    source: 'fallback',
    updatedAt: nowHHMM(),
  };
}

export async function fetchWeatherByCoords(
  lat: number,
  lon: number,
  cityName: string,
  region: string | undefined,
  source: 'geolocation' | 'city'
): Promise<WeatherData> {
  const url =
    `https://api.open-meteo.com/v1/forecast?latitude=${lat.toFixed(4)}&longitude=${lon.toFixed(4)}` +
    `&current=temperature_2m,apparent_temperature,weather_code` +
    `&daily=temperature_2m_max,temperature_2m_min,precipitation_probability_max` +
    `&timezone=auto&forecast_days=1`;

  const res = await fetch(url);
  if (!res.ok) throw new Error('Weather API failed');
  const json = await res.json();

  const temp = Math.round(json?.current?.temperature_2m ?? 21);
  const apparent = Math.round(json?.current?.apparent_temperature ?? temp);
  const code = Number(json?.current?.weather_code ?? 2);
  const tempMax =
    typeof json?.daily?.temperature_2m_max?.[0] === 'number'
      ? Math.round(json.daily.temperature_2m_max[0])
      : temp + 3;
  const tempMin =
    typeof json?.daily?.temperature_2m_min?.[0] === 'number'
      ? Math.round(json.daily.temperature_2m_min[0])
      : temp - 4;
  const precipProb = Number(json?.daily?.precipitation_probability_max?.[0] ?? 15);

  return {
    cityName,
    region,
    lat,
    lon,
    temperature: temp,
    apparentTemp: apparent,
    tempMax,
    tempMin,
    precipProb,
    weatherCode: code,
    conditionLabel: describeWeatherCode(code).label,
    source,
    updatedAt: nowHHMM(),
  };
}

export async function reverseGeocodeCity(
  lat: number,
  lon: number
): Promise<{ cityName: string; region?: string }> {
  try {
    const res = await fetch(
      `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=zh-Hant`
    );
    if (res.ok) {
      const data = await res.json();
      const city =
        data.city ||
        data.locality ||
        data.principalSubdivision ||
        '目前位置';
      const region = data.countryName || undefined;
      return { cityName: city, region };
    }
  } catch {
    // Fallback to nearest preset below
  }

  let nearest = CITY_PRESETS[0];
  let bestDist = Infinity;
  for (const c of CITY_PRESETS) {
    const d = (c.lat - lat) ** 2 + (c.lon - lon) ** 2;
    if (d < bestDist) {
      bestDist = d;
      nearest = c;
    }
  }
  return bestDist < 1.5
    ? { cityName: nearest.name, region: nearest.region }
    : { cityName: '目前位置' };
}

export interface CitySearchResult {
  name: string;
  region: string;
  lat: number;
  lon: number;
}

export async function searchCities(query: string): Promise<CitySearchResult[]> {
  const q = query.trim();
  if (!q) return [];

  const localMatches: CitySearchResult[] = CITY_PRESETS.filter(
    (c) => c.name.includes(q) || c.region.includes(q)
  ).map((c) => ({ name: c.name, region: c.region, lat: c.lat, lon: c.lon }));

  try {
    const res = await fetch(
      `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(
        q
      )}&count=6&language=zh&format=json`
    );
    if (!res.ok) return localMatches;
    const data = await res.json();
    const remote: CitySearchResult[] = (data.results || []).map(
      (r: { name: string; admin1?: string; country?: string; latitude: number; longitude: number }) => ({
        name: r.name,
        region: [r.admin1, r.country].filter(Boolean).join(' · '),
        lat: r.latitude,
        lon: r.longitude,
      })
    );
    const seen = new Set<string>();
    return [...localMatches, ...remote].filter((item) => {
      const key = `${item.name}-${item.lat.toFixed(1)}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  } catch {
    return localMatches;
  }
}
