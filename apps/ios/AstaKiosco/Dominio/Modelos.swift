import Foundation

/// Lo que devuelve la API pública del recomendador (#39). Los nombres de los
/// campos son los del JSON; ver `packages/shared-types/src/recommender.ts`.

struct Impresora: Codable, Hashable, Identifiable, Sendable {
    let id: Int
    let marca: String
    let nombre: String
}

/// La existencia de un producto. El contrato avisa de que pueden llegar
/// valores nuevos y pide tratarlos como `agotado`: con el `Codable` de serie,
/// uno desconocido hacía fallar la lectura de TODA la respuesta y la tablet no
/// enseñaba nada.
enum EstadoStock: String, Codable, Sendable {
    case disponible, bajo, agotado

    init(from decoder: any Decoder) throws {
        let valor = try decoder.singleValueContainer().decode(String.self)
        self = EstadoStock(rawValue: valor) ?? .agotado
    }
}

struct Cartucho: Codable, Hashable, Sendable {
    let marca: String
    let codigo: String
    let tipo: String
    let color: String?
    let rendimientoPaginas: Int?
    /// Botella de tinta (EcoTank, Smart Tank…) y no cartucho. `nil` si el servidor no lo dice.
    var botella: Bool? = nil
}

struct ProductoCompatible: Codable, Hashable, Identifiable, Sendable {
    enum Tipo: String, Codable, Sendable { case original, compatible }

    let id: Int
    let templateId: Int
    let sku: String?
    let nombre: String
    /// `nil` en las tablets sin almacén (las de clientes): solo compatibilidades.
    let stock: EstadoStock?
    let tipo: Tipo
    let cartuchos: [Cartucho]
}

struct Busqueda: Codable, Hashable, Sendable {
    let impresoras: [Impresora]
    let sugerencias: [Impresora]
    /// Para enlazar búsqueda, impresora y producto en la telemetría (#43).
    let busquedaId: String?
}
