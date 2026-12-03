const dayMs = 86_400_000
const projectId = process.env.POSTHOG_PROJECT_ID
const apiKey = process.env.POSTHOG_PERSONAL_API_KEY
const parisDate = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Europe/Paris', year: 'numeric', month: '2-digit', day: '2-digit',
})

export const pages = [
  ['/', 'Accueil'], ['/cv', 'CV'], ['/journey', 'Expériences (Parcours)'],
  ['/contact', 'Contact'], ['/projects', 'Projets'], ['/about', 'À propos'],
  ['/projects/rodrigues-water', 'Rodrigues'], ['/projects/opti-recom', 'OptiRecom'],
  ['/projects/cinapple', 'Cinapple'], ['/projects/queuecup', 'QueueCup'],
  ['/projects/cross-it', 'CrossIT'], ['/projects/ndc', 'Nuit du Code'],
]

const pathExpression = "replaceRegexpOne(lower(properties.$pathname), '/+$', '')"
const trackedEvents = `FROM events
  WHERE event = '$pageview'
    AND properties.$host IN ('saniamattan.com', 'www.saniamattan.com')
    AND ${pathExpression} IN (${pages.map(([path]) => "'" + (path === '/' ? '' : path) + "'").join(', ')})`

const query = `
  SELECT scope, day, path, views, visitors FROM (
  SELECT 'daily' AS scope, toString(toDate(toTimeZone(timestamp, 'Europe/Paris'))) AS day,
         ${pathExpression} AS path, count() AS views, uniqExact(distinct_id) AS visitors
  ${trackedEvents}
    AND toDate(toTimeZone(timestamp, 'Europe/Paris')) >= toDate(toTimeZone(now(), 'Europe/Paris')) - INTERVAL 29 DAY
  GROUP BY day, path
  UNION ALL
  SELECT 'history' AS scope, toString(toDate(toTimeZone(min(timestamp), 'Europe/Paris'))) AS day,
         ${pathExpression} AS path, count() AS views, uniqExact(distinct_id) AS visitors
  ${trackedEvents}
  GROUP BY path
  )
  LIMIT 1000
`

async function loadTraffic() {
  const updated = new Date()
  const end = Date.parse(parisDate.format(updated) + 'T00:00:00Z')
  const dates = Array.from({ length: 30 }, (_, i) =>
    new Date(end - (29 - i) * dayMs).toISOString().slice(0, 10))
  const demo = !projectId && !apiKey
  const series = pages.map(([path, label], index) => {
    const values = dates.map((_, i) => demo ? Math.round(8 + 5 * Math.sin(i * .7 + index) + ((i * 3 + index * 7) % 11)) : 0)
    const dailyVisitors = values.map(views => Math.ceil(views * 0.6))
    const totalVisitors = demo ? Math.max(...dailyVisitors) + 35 + index : 0
    return { path, label, values, dailyVisitors, totalVisitors }
  })
  if (demo) return { demo, dates, series, updated }

  if (!apiKey || !/^\d+$/.test(projectId ?? '')) throw new Error('Configuration PostHog incomplète.')
  const response = await fetch('https://eu.posthog.com/api/projects/' + projectId + '/query/', {
    method: 'POST', headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: { kind: 'HogQLQuery', query }, refresh: 'force_blocking' }),
    signal: AbortSignal.timeout(20000), redirect: 'error',
  })
  if (!response.ok) {
    console.error(`PostHog Query API : HTTP ${response.status}`)
    throw new Error('Lecture PostHog indisponible.')
  }
  const { results } = await response.json()
  if (!Array.isArray(results)) throw new Error('Réponse PostHog incomplète.')
  let firstDay
  for (const [scope, date, rawPath, count, uniques] of results) {
    if (typeof rawPath !== 'string') continue
    const path = rawPath.replace(/\/+$/, '') || '/'
    const item = series.find(page => page.path === path)
    if (!item) continue
    const visitors = Number(uniques)
    if (!Number.isSafeInteger(visitors) || visitors < 0) throw new Error('Nombre de visiteurs invalide.')
    if (scope === 'history') {
      item.totalVisitors = visitors
      if (!firstDay || date < firstDay) firstDay = date
      continue
    }
    const day = dates.indexOf(date)
    const value = Number(count)
    if (scope === 'daily' && day >= 0 && Number.isSafeInteger(value) && value >= 0) {
      item.values[day] = value
      item.dailyVisitors[day] = visitors
    }
  }
  const start = firstDay ? dates.filter(day => day < firstDay).length : dates.length
  return { demo, dates: dates.slice(start),
    series: series.map(item => ({ ...item, values: item.values.slice(start), dailyVisitors: item.dailyVisitors.slice(start) })), updated }
}

let cached
let pending
export async function traffic(refresh = false) {
  if (!refresh && cached && Date.now() - cached.updated.getTime() < dayMs) return cached
  if (!pending) {
    pending = loadTraffic().then(report => {
      cached = report
      return report
    }).finally(() => { pending = undefined })
  }
  try {
    return await pending
  } catch (error) {
    if (cached) return { ...cached, stale: true }
    throw error
  }
}
