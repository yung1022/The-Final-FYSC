export default async function run(page) {
  const current = { condition: 'sunny', label: 'Sunny', climate: 'Temperate', period: 'day', temperatureC: 18, windKph: 7, humidityPct: 55, iconUrl: '', iconCode: 50 };
  const territory = (id, name, x, condition, temp) => ({
    id, nationId: 'nation-test', name, x, y: 0.5, radius: 0.13,
    weather: {
      nationName: 'Test Nation',
      current: { ...current, condition, label: condition === 'rain' ? 'Light rain' : 'Sunny', temperatureC: temp },
      satellite: { capturedAt: '2026-12-23T12:00:00.000Z', cloudAmount: 0.3, cells: [] },
    },
  });
  const weather = {
    nationName: 'Test Nation', generatedAt: '2026-12-23T12:00:00.000Z', validUntil: '2026-12-23T13:00:00.000Z',
    current: { ...current, windKph: 7, humidityPct: 55, climate: 'Temperate' },
    imminentChange: null,
    forecastValidUntil: '2026-12-23T18:00:00.000Z', current, territories: [
      territory('area-a', 'North Reach', 0.35, 'sunny', 18),
      territory('area-b', 'South Vale', 0.7, 'rain', 15),
    ],
    forecast: [{ date: '2026-12-23', dayOffset: 0, label: 'Sunny', condition: 'sunny', temperatureC: 18, period: 'day', rainChancePct: 4, eventChances: {}, iconUrl: '', windKph: 7, humidityPct: 55, confidencePct: 80 }],
    hourlyForecast: [{ timestamp: '2026-12-23T12:00:00.000Z', temperatureC: 18, label: 'Sunny', condition: 'sunny', rainChancePct: 4, hourUTC: 12, humidityPct: 55, windKph: 7 }],
    alerts: [], summary: '',
  };
  await page.route('**/api/**', async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/leaderboard/nationality' && route.request().method() === 'GET') {
      await route.fulfill({ json: { account: { userId: '123456789', username: 'QA Citizen', membership: 'nation-test', residence: { territoryId: 'area-a', nationId: 'nation-test' } }, nations: [] } });
    } else if (url.pathname === '/api/leaderboard/weather') {
      await route.fulfill({ json: { nation: { id: 'nation-test', name: 'Test Nation' }, weather, nations: [{ id: 'nation-test', name: 'Test Nation' }] } });
    } else {
      await route.fulfill({ status: 404, json: { error: 'not found' } });
    }
  });
  await page.goto('http://127.0.0.1:4173/stats/weather.html');
  await page.waitForSelector('.area-option');
  const initial = await page.evaluate(() => {
    const map = document.querySelector('#territory-map').getBoundingClientRect();
    const satellite = document.querySelector('.satellite-panel').getBoundingClientRect();
    return {
      account: document.querySelector('#account-badge').innerText,
      accountConnected: document.querySelector('#account-badge').classList.contains('connected'),
      areaOptions: [...document.querySelectorAll('.area-option')].map((item) => item.innerText),
      overlap: map.right > satellite.left && satellite.right > map.left && map.bottom > satellite.top && satellite.bottom > map.top,
      columns: getComputedStyle(document.querySelector('.map-and-satellite')).gridTemplateColumns,
      residenceButton: document.querySelector('#set-residence').innerText,
    };
  });
  await page.getByRole('button', { name: 'South Vale', exact: true }).click();
  const after = await page.evaluate(() => ({ selected: document.querySelector('#area-picker .selected')?.innerText, title: document.querySelector('#satellite-title').innerText, condition: document.querySelector('#condition').innerText }));
  await page.screenshot({ path: 'artifacts/weather-desktop-final.png', fullPage: true });
  return { initial, after };
}
