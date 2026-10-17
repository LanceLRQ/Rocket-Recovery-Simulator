/** Sutton–Graves 驻点热流（W/m²）；等效迎风曲率半径 4.5 m [近似]。 */
export function stagnationHeatFlux(density: number, airSpeed: number): number {
  return 1.7415e-4 * Math.sqrt(Math.max(0, density) / 4.5) * Math.max(0, airSpeed) ** 3
}
