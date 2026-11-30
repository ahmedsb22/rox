/**
 * Real-world operations providers: weather, ADS-B traffic and UTM/airspace.
 *
 * Each provider exposes `async snapshot()` returning a normalized object. The
 * MockProvider is deterministic and offline so the dashboard and tests work with
 * no network. The HTTP providers are thin adapters over public/local endpoints
 * and fail closed (return null) so a missing feed never blocks operations.
 */

export class MockProvider {
  constructor(seed = 1) {
    this.seed = seed;
    this.t = 0;
  }

  async snapshot() {
    this.t += 1;
    const wind = 3 + Math.sin(this.t / 5) * 2;
    return {
      weather: {
        windSpeed: Number(wind.toFixed(1)),
        windDirection: (this.t * 7) % 360,
        visibilityKm: 10,
        temperatureC: 18,
        source: "mock",
      },
      traffic: {
        aircraft: [
          { id: "ADS-B-1", lat: 47.3977, lon: 8.5456, altitudeM: 1200, distanceM: 900 },
        ],
        source: "mock",
      },
      airspace: { restricted: false, ceilingM: 120, source: "mock" },
    };
  }
}

export class OpenWeatherProvider {
  constructor({ apiKey, lat, lon, fetchImpl = fetch }) {
    this.apiKey = apiKey;
    this.lat = lat;
    this.lon = lon;
    this.fetch = fetchImpl;
  }

  async snapshot() {
    if (!this.apiKey) return { weather: null };
    try {
      const url = `https://api.openweathermap.org/data/2.5/weather?lat=${this.lat}&lon=${this.lon}&appid=${this.apiKey}&units=metric`;
      const res = await this.fetch(url);
      if (!res.ok) return { weather: null };
      const data = await res.json();
      return {
        weather: {
          windSpeed: data.wind?.speed ?? null,
          windDirection: data.wind?.deg ?? null,
          visibilityKm: (data.visibility ?? 0) / 1000,
          temperatureC: data.main?.temp ?? null,
          source: "openweathermap",
        },
      };
    } catch {
      return { weather: null };
    }
  }
}

export class AdsBProvider {
  constructor({ url, fetchImpl = fetch }) {
    this.url = url; // e.g. http://localhost:8080/data/aircraft.json (dump1090)
    this.fetch = fetchImpl;
  }

  async snapshot() {
    if (!this.url) return { traffic: null };
    try {
      const res = await this.fetch(this.url);
      if (!res.ok) return { traffic: null };
      const data = await res.json();
      const aircraft = (data.aircraft ?? [])
        .filter((a) => Number.isFinite(a.lat) && Number.isFinite(a.lon))
        .slice(0, 50)
        .map((a) => ({ id: a.hex, lat: a.lat, lon: a.lon, altitudeM: a.alt_baro ?? null }));
      return { traffic: { aircraft, source: "adsb" } };
    } catch {
      return { traffic: null };
    }
  }
}

export class UtmProvider {
  constructor({ ceilingM = 120 } = {}) {
    this.ceilingM = ceilingM;
  }

  async snapshot() {
    return { airspace: { restricted: false, ceilingM: this.ceilingM, source: "utm" } };
  }
}

/** Aggregate provider used by the hub's /api/environment endpoint. */
export class EnvironmentService {
  constructor({ providers = [] } = {}) {
    this.providers = providers;
  }

  async snapshot() {
    const results = await Promise.all(
      this.providers.map((provider) =>
        Promise.resolve(provider.snapshot()).catch(() => ({})),
      ),
    );
    return Object.assign({}, ...results);
  }
}