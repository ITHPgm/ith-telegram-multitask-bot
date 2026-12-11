// Enhanced utility module, compatible with Node.js 18+ and ES modules.
// Install: npm install expr-eval
// Keep this file in the same location as your original module so ../config.js resolves.
// New exports need command handlers in your Telegram bot before users can call them.
import { randomInt, randomUUID, createHash } from 'node:crypto';
import { Parser } from 'expr-eval';
import { config } from '../config.js';

const parser = new Parser({
  operators: {
    add: true, subtract: true, multiply: true, divide: true,
    remainder: true, power: true, factorial: false,
    comparison: false, logical: false, conditional: false, assignment: false
  }
});

const TIMEOUT_MS = 12000;
const CACHE_LIMIT = 100;
const cache = new Map();

function requiredText(value, label, maxLength) {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} is required.`);
  const text = value.trim();
  if (text.length > maxLength) throw new Error(`${label} must be ${maxLength} characters or fewer.`);
  return text;
}

function getCached(key) {
  const item = cache.get(key);
  if (!item) return undefined;
  if (Date.now() >= item.expiresAt) { cache.delete(key); return undefined; }
  return item.value;
}

function setCached(key, value, ttlMs) {
  if (cache.has(key)) cache.delete(key);
  while (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
  cache.set(key, { value, expiresAt: Date.now() + ttlMs });
}

async function safeFetch(url, service) {
  try {
    return await fetch(url, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (error) {
    if (error?.name === 'TimeoutError' || error?.name === 'AbortError') {
      throw new Error(`${service} took too long to respond. Please try again.`);
    }
    throw new Error(`Could not connect to ${service}. Please try again.`);
  }
}

async function fetchJson(url, service) {
  const response = await safeFetch(url, service);
  if (!response.ok) throw new Error(`${service} returned an error (${response.status}).`);
  try { return await response.json(); }
  catch { throw new Error(`${service} returned an invalid response.`); }
}

export function calculate(expression) {
  const input = requiredText(expression, 'Expression', 120);
  if (!/^[0-9+\-*/().,%^\s]+$/.test(input)) {
    throw new Error('Use numbers and basic operators only. Example: /calc (18 + 7) * 3 / 5');
  }
  // A trailing percentage means its decimal value: 10% = 0.1, not a 10% increase.
  const normalized = input.replace(/(\d+(?:\.\d+)?)\s*%/g, '($1/100)');
  let value;
  try { value = parser.evaluate(normalized); }
  catch { throw new Error('Invalid expression. Example: /calc (18 + 7) * 3 / 5'); }
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new Error('That expression does not produce a valid finite number.');
  }
  return Number(value.toPrecision(12)).toString();
}

export async function shortenUrl(rawUrl) {
  const input = requiredText(rawUrl, 'URL', 2048);
  let url;
  try { url = new URL(input); }
  catch { throw new Error('Enter a complete URL beginning with https:// or http://'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) {
    throw new Error('Use an HTTP or HTTPS URL without embedded credentials.');
  }
  const endpoint = `https://is.gd/create.php?format=simple&url=${encodeURIComponent(url.toString())}`;
  const response = await safeFetch(endpoint, 'The URL shortener');
  const result = (await response.text()).trim();
  let shortUrl;
  try { shortUrl = new URL(result); } catch { /* service did not return a URL */ }
  if (!response.ok || !shortUrl || !['http:', 'https:'].includes(shortUrl.protocol)) {
    throw new Error('The URL could not be shortened. Please check it or try again later.');
  }
  return shortUrl.toString();
}

export function qrImageUrl(text) {
  const input = requiredText(text, 'QR text', 1800);
  // The text is sent to this third-party service: never use it for secrets.
  return `https://api.qrserver.com/v1/create-qr-code/?size=640x640&format=png&data=${encodeURIComponent(input)}`;
}

const WEATHER_DESCRIPTIONS = {
  0: 'Clear sky', 1: 'Mainly clear', 2: 'Partly cloudy', 3: 'Overcast',
  45: 'Fog', 48: 'Rime fog', 51: 'Light drizzle', 53: 'Moderate drizzle', 55: 'Dense drizzle',
  56: 'Light freezing drizzle', 57: 'Dense freezing drizzle', 61: 'Slight rain',
  63: 'Moderate rain', 65: 'Heavy rain', 66: 'Light freezing rain', 67: 'Heavy freezing rain',
  71: 'Slight snow', 73: 'Moderate snow', 75: 'Heavy snow', 77: 'Snow grains',
  80: 'Rain showers', 81: 'Moderate rain showers', 82: 'Violent rain showers',
  85: 'Slight snow showers', 86: 'Heavy snow showers', 95: 'Thunderstorm',
  96: 'Thunderstorm with hail', 99: 'Heavy thunderstorm with hail'
};

export async function weatherFor(place) {
  const input = requiredText(place, 'Location', 100);
  const key = `weather:${input.toLowerCase()}`;
  const cached = getCached(key);
  if (cached) return { ...cached };
  const geoUrl = new URL(config.weatherGeocodingUrl);
  geoUrl.search = new URLSearchParams({ name: input, count: '1', language: 'en', format: 'json' });
  if (config.weatherApiKey) geoUrl.searchParams.set('apikey', config.weatherApiKey);
  const geo = await fetchJson(geoUrl, 'Location search');
  const location = geo.results?.[0];
  if (!location) throw new Error(`I could not find “${input}”. Try adding its country.`);

  const forecastUrl = new URL(config.weatherForecastUrl);
  forecastUrl.search = new URLSearchParams({
    latitude: String(location.latitude), longitude: String(location.longitude),
    current: 'temperature_2m,relative_humidity_2m,apparent_temperature,weather_code,wind_speed_10m',
    timezone: 'auto'
  });
  if (config.weatherApiKey) forecastUrl.searchParams.set('apikey', config.weatherApiKey);
  const forecast = await fetchJson(forecastUrl, 'Weather service');
  const current = forecast.current;
  if (!current || !Number.isFinite(current.temperature_2m)) {
    throw new Error('The weather service did not return current conditions.');
  }
  const result = {
    place: [location.name, location.admin1, location.country].filter(Boolean).join(', '),
    temperature: current.temperature_2m,
    feelsLike: current.apparent_temperature,
    humidity: current.relative_humidity_2m,
    wind: current.wind_speed_10m,
    description: WEATHER_DESCRIPTIONS[current.weather_code] || 'Current conditions',
    unit: forecast.current_units?.temperature_2m || '°C',
    windUnit: forecast.current_units?.wind_speed_10m || 'km/h',
    time: current.time,
    timezone: forecast.timezone
  };
  setCached(key, result, 5 * 60 * 1000);
  return { ...result };
}

export async function convertCurrency(amountValue, fromValue, toValue) {
  const raw = String(amountValue ?? '').trim();
  const amount = Number(raw);
  const from = String(fromValue || '').trim().toUpperCase();
  const to = String(toValue || '').trim().toUpperCase();
  if (!raw || !Number.isFinite(amount) || amount <= 0 || amount > 1e12) {
    throw new Error('Enter a positive amount. Example: /convert 100 USD NGN');
  }
  if (!/^[A-Z]{3}$/.test(from) || !/^[A-Z]{3}$/.test(to)) {
    throw new Error('Use three-letter currency codes. Example: /convert 100 USD NGN');
  }
  if (from === to) return { amount, from, to, rate: 1, date: 'same currency', result: amount };
  const key = `rate:${from}:${to}`;
  let rateData = getCached(key);
  if (!rateData) {
    const endpoint = `https://api.frankfurter.dev/v2/rate/${from.toLowerCase()}/${to.toLowerCase()}`;
    rateData = await fetchJson(endpoint, 'Exchange-rate service');
    if (!Number.isFinite(rateData.rate) || rateData.rate <= 0) {
      throw new Error('That currency pair is not available from the exchange-rate source.');
    }
    setCached(key, rateData, 30 * 60 * 1000);
  }
  // Indicative reference rate, not necessarily the rate a bank or payment provider charges.
  return { amount, from, to, rate: rateData.rate, date: rateData.date, result: amount * rateData.rate };
}

export function textStats(text) {
  if (typeof text !== 'string') throw new Error('Provide text to analyze.');
  if (text.length > 50000) throw new Error('Text must be 50,000 characters or fewer.');
  const trimmed = text.trim();
  const parts = trimmed ? trimmed.split(/\s+/u) : [];
  const sentences = trimmed ? trimmed.split(/[.!?]+(?:\s+|$)/u).filter(part => part.trim()).length : 0;
  return {
    characters: [...text].length,
    charactersNoSpaces: [...text.replace(/\s/gu, '')].length,
    words: parts.length,
    lines: text ? text.split(/\r\n|\r|\n/).length : 0,
    sentences,
    paragraphs: trimmed ? trimmed.split(/(?:\r\n|\r|\n)\s*(?:\r\n|\r|\n)+/u).length : 0,
    readingTimeMinutes: parts.length ? Math.ceil(parts.length / 200) : 0
  };
}

export function createPassword(lengthValue = '18') {
  const raw = String(lengthValue).trim();
  if (!/^\d+$/.test(raw)) throw new Error('Choose a password length from 12 to 64. Example: /password 20');
  const length = Number(raw);
  if (!Number.isInteger(length) || length < 12 || length > 64) {
    throw new Error('Choose a password length from 12 to 64. Example: /password 20');
  }
  const groups = [
    'ABCDEFGHJKLMNPQRSTUVWXYZ', 'abcdefghijkmnopqrstuvwxyz',
    '23456789', '!@#$%&*_-+='
  ];
  const all = groups.join('');
  const pick = chars => chars[randomInt(chars.length)];
  const chars = groups.map(pick);
  while (chars.length < length) chars.push(pick(all));
  for (let i = chars.length - 1; i > 0; i--) {
    const j = randomInt(i + 1);
    [chars[i], chars[j]] = [chars[j], chars[i]];
  }
  return chars.join('');
}

export const createUuid = () => randomUUID();

// New: unbiased random integer, with inclusive minimum and maximum.
export function randomNumber(minValue, maxValue) {
  const validInteger = value => /^-?\d+$/.test(String(value ?? '').trim());
  if (!validInteger(minValue) || !validInteger(maxValue)) {
    throw new Error('Enter two whole numbers. Example: /random 1 100');
  }
  const min = Number(minValue), max = Number(maxValue);
  if (!Number.isSafeInteger(min) || !Number.isSafeInteger(max) || min > max || max - min > 1000000000) {
    throw new Error('Use a valid range no larger than 1,000,000,000.');
  }
  return min + randomInt(max - min + 1);
}

// New: quick conversion for a few common length, weight and temperature units.
export function convertUnits(valueInput, fromInput, toInput) {
  const raw = String(valueInput ?? '').trim();
  const value = Number(raw);
  const from = String(fromInput || '').trim().toLowerCase();
  const to = String(toInput || '').trim().toLowerCase();
  if (!raw || !Number.isFinite(value)) throw new Error('Enter a valid number. Example: /unit 10 km mi');
  const groups = {
    length: { m: 1, km: 1000, cm: 0.01, mi: 1609.344, ft: 0.3048 },
    mass: { kg: 1, g: 0.001, lb: 0.45359237 }
  };
  const has = (obj, key) => Object.hasOwn(obj, key);
  let result;
  if (['c', 'f', 'k'].includes(from) && ['c', 'f', 'k'].includes(to)) {
    const celsius = from === 'c' ? value : from === 'f' ? (value - 32) * 5 / 9 : value - 273.15;
    if (celsius < -273.15) throw new Error('Temperature cannot be below absolute zero.');
    result = to === 'c' ? celsius : to === 'f' ? celsius * 9 / 5 + 32 : celsius + 273.15;
  } else {
    const group = Object.values(groups).find(units => has(units, from) && has(units, to));
    if (!group) throw new Error('Choose compatible units: m, km, cm, mi, ft; kg, g, lb; or c, f, k.');
    result = value * group[from] / group[to];
  }
  if (!Number.isFinite(result)) throw new Error('The converted value is too large.');
  return { value, from, to, result: Number(result.toPrecision(12)) };
}

// New: create a URL-friendly label, e.g. “My Product” -> “my-product”.
export function createSlug(text) {
  const input = requiredText(text, 'Text', 500);
  const slug = input.normalize('NF0KD').replace(/[\u0300-\u036f]/g, '')
    .toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
  if (!slug) throw new Error('Could not create a slug from this text.');
  return slug;
}

// New: SHA-256 for checking text integrity. Never use this as a password-storage scheme.
export function hashText(text) {
  if (typeof text !== 'string' || !text || text.length > 50000) {
    throw new Error('Provide text of up to 50,000 characters to hash.');
  }
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

// New: quick breakdown for tips and splitting a bill.
export function splitBill(totalValue, peopleValue = '1', tipPercentValue = '0') {
  const entries = [totalValue, peopleValue, tipPercentValue].map(v => String(v ?? '').trim());
  const [total, people, tipPercent] = entries.map(Number);
  if (entries.some(v => !v) || !Number.isFinite(total) || total < 0 || total > 1e12 ||
      !/^\d+$/.test(entries[1]) || !Number.isInteger(people) || people < 1 || people > 1000 ||
      !Number.isFinite(tipPercent) || tipPercent < 0 || tipPercent > 100) {
    throw new Error('Example: /split 10000 4 10 (total, people, tip percent)');
  }
  const tip = total * tipPercent / 100;
  return { total, people, tipPercent, tip, totalWithTip: total + tip, perPerson: (total + tip) / people };
}
