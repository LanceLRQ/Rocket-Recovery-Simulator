import { bindLocale } from './localizedDom'

export type CountryCode = 'US' | 'CN'

const starPoints = Array.from({ length: 10 }, (_, index) => {
  const angle = (index * 36 - 90) * Math.PI / 180
  const radius = index % 2 === 0 ? 1 : 0.381966
  return `${(Math.cos(angle) * radius).toFixed(4)},${(Math.sin(angle) * radius).toFixed(4)}`
}).join(' ')

function star(x: number, y: number, radius: number, rotation = 0): string {
  return `<polygon points="${starPoints}" transform="translate(${x} ${y}) rotate(${rotation}) scale(${radius})"/>`
}

// Executive Order 10834 specifies the stripe width, union and nine staggered star rows.
const stripe = 1000 / 13
const unionWidth = 760
const unionHeight = 7 * stripe
const stripes = Array.from({ length: 13 }, (_, row) =>
  `<rect y="${row * stripe}" width="1900" height="${stripe}" fill="${row % 2 === 0 ? '#b31942' : '#fff'}"/>`).join('')
const usStars = Array.from({ length: 9 }, (_, row) => Array.from({ length: row % 2 === 0 ? 6 : 5 }, (_, column) =>
  star((2 * column + 1 + row % 2) * unionWidth / 12, (row + 1) * unionHeight / 10, 30.8)).join('')).join('')

// 国旗制法说明以 30 × 20 为网格，四颗小星各有一尖朝向大星中心。
const cnStars = [[10, 2], [12, 4], [12, 7], [10, 9]].map(([x, y]) =>
  star(x, y, 1, Math.atan2(5 - y, 5 - x) * 180 / Math.PI + 90)).join('')

export function createCountryFlag(country: CountryCode): SVGSVGElement {
  const flag = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  flag.classList.add('lobby-vehicle__flag')
  flag.dataset.country = country
  flag.setAttribute('role', 'img')
  flag.setAttribute('viewBox', country === 'US' ? '0 0 1900 1000' : '0 0 30 20')
  bindLocale(flag, country === 'US' ? ['美国国旗', 'United States flag'] : ['中国国旗', 'Chinese flag'], 'aria-label')
  flag.innerHTML = country === 'US'
    ? `${stripes}<rect width="${unionWidth}" height="${unionHeight}" fill="#0a3161"/><g fill="#fff">${usStars}</g>`
    : `<rect width="30" height="20" fill="#de2910"/><g fill="#ffde00">${star(5, 5, 3)}${cnStars}</g>`
  return flag
}
