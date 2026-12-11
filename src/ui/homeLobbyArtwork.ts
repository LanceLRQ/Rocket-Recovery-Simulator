import type { HangarVehicle, UpcomingLobbyDomain } from './homeLobbyDomains'
import { el } from './localizedDom'

export function lobbySvg(viewBox: string, markup: string): SVGSVGElement {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  svg.setAttribute('viewBox', viewBox)
  svg.setAttribute('aria-hidden', 'true')
  svg.setAttribute('focusable', 'false')
  // Markup comes from the static lobby artwork.
  svg.innerHTML = markup
  return svg
}

export function vehicleArtwork(artwork: HangarVehicle['artwork']): SVGSVGElement | HTMLImageElement {
  if ('silhouette' in artwork) return lobbySvg('0 0 120 128', artwork.silhouette)
  const image = el('img', undefined)
  image.src = artwork.src
  image.alt = ''
  return image
}

const terrain = {
  LUNAR_LANDING: `
    <path fill="#444f63" d="M0 635 172 610l112-7 146 20 118-26 162-44 125-10 149 24 115 44 177 19 164-12v282H0Z"/>
    <path fill="#222b3a" d="m0 662 219-43 153 13 115 30 108-13 121-59 112-19 140 19 121 60 145 39 206-18v229H0Z"/>
    <path fill="#303a4b" d="m475 678 132-24 117-59 108-19 126 19 89 44-118-25-88 2-106 24-86 40z"/>
    <path fill="#151d2b" d="M0 744c194-44 300-23 472 18s301 27 426-11 299-41 542 2v147H0Z"/>
    <path fill="#263040" d="M433 814c59-28 196-35 276-6-54-9-146-5-197 17 44 13 103 15 170 11-76 17-220 12-249-22Zm529-41c34-15 101-20 158-3-43-5-87-1-108 11 30 10 63 9 91 8-45 9-121 6-141-16Z"/>
    <g fill="#384557" opacity=".55"><path d="m190 846 40-12 28 3-44 13zM566 749l25-9 23 3-19 8zm417 97 33-12 30 2-33 14zm258-92 54-9 26 3-64 11z"/><path d="m610 865 18-7 20 2-8 8zm223-108 26-5 15 5-41 5zm311 70 12-8 23 3-16 7z"/></g>`,
  MARS_EDL: `
    <path fill="#9a5038" d="m0 635 156-37 119 8 140-36 100-35 112 17 102 48 127-16 115-46 137 11 170 70 162-9v290H0Z" opacity=".58"/>
    <path fill="#743c2e" d="m0 672 166-21 120-50 130 7 135 30 132-26 161-22 96 21 140 56 177 16 183-28v245H0Z"/>
    <path fill="#512b24" d="M0 732c170-58 291-63 530-11s401-27 511-38 253 10 399 52v165H0Z"/>
    <path fill="#66392e" d="M0 760c179-61 286-62 507-11s391-20 546-47c-118 28-285 103-477 92S238 712 0 817z" opacity=".72"/>
    <path fill="#2e1a1a" d="M0 850c226-89 379-26 590-21s286-48 420-48 269 16 430 71v48H0Z"/>
    <path fill="#482a24" d="M273 845c162-32 313 25 544-12-153 61-392 16-544 12Zm643 31c106-46 218-49 361-8-144-22-223-17-361 8Z"/>`,
} satisfies Record<UpcomingLobbyDomain | 'LUNAR_LANDING', string>

export function createUpcomingStage(domain: UpcomingLobbyDomain) {
  const element = el('div', 'lobby-upcoming-stage')
  element.dataset.domain = domain
  element.setAttribute('aria-hidden', 'true')
  const landscape = lobbySvg('0 0 1440 900', terrain[domain])
  landscape.classList.add('lobby-upcoming-stage__terrain')
  landscape.setAttribute('preserveAspectRatio', 'xMidYMid slice')
  const vehicle = el('div', 'lobby-upcoming-stage__vehicle')
  element.append(landscape, vehicle)
  return { element, vehicle }
}
