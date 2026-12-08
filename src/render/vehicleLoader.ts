import type { Texture } from 'three'
import type { RenderVehicle } from './renderSetup'
import type { VehicleModel } from './vehicleModel'

type VehicleFactory = (steelEnvironment?: Texture, variantId?: string) => VehicleModel

const importFactories: Record<RenderVehicle, () => Promise<VehicleFactory>> = {
  FALCON9: async () => {
    const { RocketModel } = await import('./rocket')
    return () => new RocketModel()
  },
  FALCON_HEAVY: async () => {
    const { FalconHeavyModel } = await import('./falconHeavy')
    return () => new FalconHeavyModel()
  },
  SUPER_HEAVY: async () => {
    const { SuperHeavyModel } = await import('./superHeavy')
    return () => new SuperHeavyModel()
  },
  STARSHIP: async () => {
    const { StarshipModel } = await import('./starship')
    return () => new StarshipModel()
  },
  zhuque3: async () => {
    const { Zhuque3Model } = await import('./zhuque3')
    return (environment, variantId) => new Zhuque3Model(environment, variantId)
  },
  CZ10B: async () => {
    const { CZ10BModel } = await import('./cz10b')
    return (_, variantId) => new CZ10BModel(variantId)
  },
  NEW_GLENN: async () => {
    const { NewGlennModel } = await import('./newGlenn')
    return () => new NewGlennModel()
  },
  NEW_SHEPARD: async () => {
    const { NewShepardModel } = await import('./newShepard')
    return () => new NewShepardModel()
  },
}

const modules = new Map<RenderVehicle, Promise<VehicleFactory>>()
const factories = new Map<RenderVehicle, VehicleFactory>()

export function loadVehicleFactory(vehicle: RenderVehicle): Promise<VehicleFactory> {
  let pending = modules.get(vehicle)
  if (!pending) {
    pending = importFactories[vehicle]().then(factory => {
      factories.set(vehicle, factory)
      return factory
    }, error => {
      modules.delete(vehicle)
      throw error
    })
    modules.set(vehicle, pending)
  }
  return pending
}

export async function loadVehicleModel(
  vehicle: RenderVehicle,
  steelEnvironment?: Texture,
  variantId?: string,
): Promise<VehicleModel> {
  const factory = await loadVehicleFactory(vehicle)
  return factory(steelEnvironment, variantId)
}

export function getCachedVehicleFactory(vehicle: RenderVehicle): VehicleFactory | undefined {
  return factories.get(vehicle)
}

let prefetchOrder: readonly RenderVehicle[] = []
let prefetchScheduled = false

function schedulePrefetch(): void {
  const next = prefetchOrder.find(vehicle => !modules.has(vehicle))
  if (!next) {
    prefetchScheduled = false
    return
  }
  prefetchScheduled = true
  const prefetch = async () => {
    const vehicle = prefetchOrder.find(vehicle => !modules.has(vehicle))
    if (vehicle) {
      prefetchOrder = prefetchOrder.filter(item => item !== vehicle)
      await loadVehicleFactory(vehicle).catch(() => { /* Retry on demand. */ })
    }
    schedulePrefetch()
  }
  if (typeof requestIdleCallback === 'function') requestIdleCallback(() => void prefetch())
  else setTimeout(prefetch, 0)
}

export function prefetchVehicleModels(order: readonly RenderVehicle[]): void {
  prefetchOrder = order
  if (!prefetchScheduled) schedulePrefetch()
}
