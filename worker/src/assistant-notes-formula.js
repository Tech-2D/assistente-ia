// Synced with the Notas calculation in Tech-2D/web src/pegaki/lib/grades.ts.

const ANNUAL_PASS = 7
const FINAL_PASS = 6
const RECOVERED_CAP = 7
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100
/** Média anual = (M1 + M2 × 2) / 3. Com só o 1º semestre, a anual é a própria M1. */
function calculate(m1, m2, rec) {
  if (m1 === null && m2 === null) {
    return { recovered: null, annual: null, needed: null, final: null, situation: 'sem-notas' }
  }
  if (m2 === null) {
    return { recovered: null, annual: m1, needed: null, final: null, situation: 'andamento' }
  }
  const first = m1 ?? 0
  // Se o 2º semestre supera o 1º, a média recuperada passa a compor a anual (teto 7,00).
  // Ela só substitui o 1º semestre quando aumenta a nota: com M1 ≥ 7 o teto nunca pode rebaixá-la.
  const candidate = round2(Math.min((first + m2) / 2, RECOVERED_CAP))
  const recovered = m2 > first && candidate > first ? candidate : null
  const annual = round2(((recovered ?? first) + m2 * 2) / 3)
  if (annual >= ANNUAL_PASS) {
    return { recovered, annual, needed: null, final: null, situation: 'aprovado' }
  }
  const needed = Math.max(0, round2(FINAL_PASS * 2 - annual))
  if (rec === null) {
    return { recovered, annual, needed, final: null, situation: 'recuperacao' }
  }
  const final = round2((rec + annual) / 2)
  return { recovered, annual, needed, final, situation: final >= FINAL_PASS ? 'aprovado-rec' : 'reprovado' }
}

const DEFAULT_N1_WEIGHT = 50
/**
 * Média do semestre = N1 × peso + N2 × (100 − peso), com o peso da N1 em %.
 * No padrão (50%) é a média simples. Só existe quando as duas notas foram lançadas.
 */
function semesterAverage(n1, n2, n1Weight = DEFAULT_N1_WEIGHT) {
  return n1 === null || n2 === null ? null : round2((n1 * n1Weight + n2 * (100 - n1Weight)) / 100)
}

const semesterValue = (s) => (s.mode === 'media' ? s.avg : semesterAverage(s.n1, s.n2, s.weight))
/** As notas ainda vazias do semestre; 'fill' preenche cada uma delas com o mesmo valor. */
function blanks(s) {
  return s.mode === 'media' ? [s.avg] : [s.n1, s.n2]
}
function fill(s, x) {
  return { ...s, n1: s.n1 ?? x, n2: s.n2 ?? x, avg: s.avg ?? x }
}

function missingLabels(s, ord) {
  if (s.mode === 'media') return s.avg === null ? [`média do ${ord} sem.`] : []
  // Sem nenhuma das duas, tirar x nas duas é o mesmo que ter média x, qualquer que seja o peso.
  if (s.n1 === null && s.n2 === null) return [`média do ${ord} sem.`]
  return [s.n1 === null ? `N1 do ${ord} sem.` : null, s.n2 === null ? `N2 do ${ord} sem.` : null].filter((v) => v !== null)
}

/**
 * Menor nota (de 0,01 em 0,01) que, tirada em todas as notas que faltam, fecha a anual com 7.
 * A anual só cresce com cada nota, então dá para achar por busca binária.
 */
function passTarget(s1, s2) {
  const all = [...blanks(s1), ...blanks(s2)]
  if (all.every((v) => v === null) || all.every((v) => v !== null)) return null
  const annualWith = (x) => calculate(semesterValue(fill(s1, x)), semesterValue(fill(s2, x)), null).annual
  const missing = [...missingLabels(s1, '1º'), ...missingLabels(s2, '2º')]
  if (annualWith(10) < ANNUAL_PASS) return { min: null, missing }
  let lo = 0
  let hi = 1000
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (annualWith(mid / 100) >= ANNUAL_PASS) hi = mid
    else lo = mid + 1
  }
  return { min: lo / 100, missing }
}

/** Calcula tudo, com cada semestre no seu modo (N1/N2 ou média). */
export function calculateSemesters(s1, s2, rec) {
  const m1 = semesterValue(s1)
  const m2 = semesterValue(s2)
  const target = passTarget(s1, s2)
  const anyNote = [...blanks(s1), ...blanks(s2)].some((v) => v !== null)
  // Sem o 1º semestre ainda não dá para fechar o ano: não conta ele como zero.
  if (m1 === null && m2 !== null) {
    return { recovered: null, annual: null, needed: null, final: null, situation: 'andamento', m1, m2, target }
  }
  const result = calculate(m1, m2, rec)
  // Com alguma nota lançada mas nenhum semestre completo, o ano está em andamento.
  if (result.situation === 'sem-notas' && anyNote) result.situation = 'andamento'
  return { ...result, m1, m2, target }
}
