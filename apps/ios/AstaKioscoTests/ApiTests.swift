import Foundation
import Testing
@testable import AstaKiosco

/// #40 · El cliente de la API. Lo que importa: que una tablet sin conexión o con
/// una key mal puesta no reviente delante del cliente, y que cada fallo se
/// distinga para poder decir algo útil en pantalla. Los mismos casos que
/// `ApiYCacheTest.kt` en Android.

struct TransporteFalso: Transporte {
    var estado = 200
    var cuerpo = Data()
    var falla = false
    var vista: (@Sendable (URLRequest) -> Void)? = nil

    func enviar(_ peticion: URLRequest) async throws -> (Data, HTTPURLResponse) {
        vista?(peticion)
        if falla { throw URLError(.notConnectedToInternet) }
        return (cuerpo, HTTPURLResponse(url: peticion.url!, statusCode: estado, httpVersion: nil, headerFields: nil)!)
    }
}

private func cliente(_ t: TransporteFalso) -> ClienteApi {
    ClienteApi(config: ConfigApi(base: "http://kiosco.test", apiKey: "clave"), transporte: t)
}

private let busquedaJSON = Data(#"{"data":[{"id":1726,"marca":"HP","nombre":"P1606"}],"sugerencias":[],"meta":{"busquedaId":"1411"}}"#.utf8)

@Suite struct ApiTests {
    @Test func buscaYMandaLaKey() async {
        final class Vista: @unchecked Sendable { var peticion: URLRequest? }
        let vista = Vista()
        let r = await cliente(TransporteFalso(cuerpo: busquedaJSON, vista: { vista.peticion = $0 })).buscarImpresoras("HL 2350")
        #expect(r == .ok(Busqueda(impresoras: [Impresora(id: 1726, marca: "HP", nombre: "P1606")], sugerencias: [], busquedaId: "1411")))
        #expect(vista.peticion?.value(forHTTPHeaderField: "X-API-Key") == "clave")
        #expect(vista.peticion?.url?.absoluteString == "http://kiosco.test/api/v1/kiosk/recommender/printers?q=HL%202350&limit=12")
    }

    /// #120 · Con un token de tablet, por las rutas del kiosco, y con la versión.
    @Test func conTokenDeTabletVaPorElKiosco() async {
        final class Vista: @unchecked Sendable { var peticion: URLRequest? }
        let vista = Vista()
        let token = "asta_kio_" + String(repeating: "A", count: 43)
        let api = ClienteApi(config: ConfigApi(base: "http://kiosco.test", apiKey: token, version: "1.2.0"),
                             transporte: TransporteFalso(cuerpo: busquedaJSON, vista: { vista.peticion = $0 }))
        _ = await api.buscarImpresoras("m404")
        #expect(vista.peticion?.url?.absoluteString == "http://kiosco.test/api/v1/kiosk/recommender/printers?q=m404&limit=12")
        #expect(vista.peticion?.value(forHTTPHeaderField: "X-API-Key") == token)
        #expect(vista.peticion?.value(forHTTPHeaderField: "X-App-Version") == "1.2.0")
    }

    /// #46 · El latido, a la ruta del kiosco.
    @Test func elLatidoVaAlKiosco() async {
        final class Vista: @unchecked Sendable { var peticion: URLRequest? }
        let vista = Vista()
        let token = "asta_kio_" + String(repeating: "A", count: 43)
        let tablet = ClienteApi(config: ConfigApi(base: "http://kiosco.test", apiKey: token),
                                transporte: TransporteFalso(cuerpo: Data("{}".utf8), vista: { vista.peticion = $0 }))
        #expect(await tablet.latir())
        #expect(vista.peticion?.url?.absoluteString == "http://kiosco.test/api/v1/kiosk/latido")
    }

    /// El contrato avisa: `stock` puede traer valores nuevos y hay que tratarlos
    /// como agotado. Antes uno desconocido rompía la lectura entera.
    @Test func unaExistenciaDesconocidaEsAgotado() async {
        let cuerpo = Data(#"{"data":[{"id":1,"templateId":1,"sku":null,"nombre":"ASTA TONER CE278A","stock":"reservado","tipo":"compatible","cartuchos":[]},{"id":2,"templateId":2,"sku":null,"nombre":"ASTA TONER CB435A","stock":"bajo","tipo":"compatible","cartuchos":[]}],"meta":{}}"#.utf8)
        let r = await cliente(TransporteFalso(cuerpo: cuerpo)).compatiblesDe(1726, busquedaId: nil)
        guard case let .ok(productos) = r else { Issue.record("no se pudo leer: \(r)"); return }
        #expect(productos.map(\.stock) == [.agotado, .bajo])
    }

    @Test func sinRedEsRed() async {
        #expect(await cliente(TransporteFalso(falla: true)).buscarImpresoras("x") == .fallo(.red))
    }

    @Test func unaKeyMalPuestaEsPermiso() async {
        #expect(await cliente(TransporteFalso(estado: 401)).buscarImpresoras("x") == .fallo(.permiso))
        #expect(await cliente(TransporteFalso(estado: 403)).buscarImpresoras("x") == .fallo(.permiso))
    }

    @Test func elErpCaidoSeDistingueDeUnFalloNuestro() async {
        let odoo = Data(#"{"error":{"code":"ODOO_UNAVAILABLE","message":"x"}}"#.utf8)
        #expect(await cliente(TransporteFalso(estado: 503, cuerpo: odoo)).buscarImpresoras("x") == .fallo(.erp))
        #expect(await cliente(TransporteFalso(estado: 503)).buscarImpresoras("x") == .fallo(.servidor))
        #expect(await cliente(TransporteFalso(estado: 500)).buscarImpresoras("x") == .fallo(.servidor))
    }

    @Test func unaRespuestaIlegibleEsServidor() async {
        #expect(await cliente(TransporteFalso(cuerpo: Data("<html>".utf8))).buscarImpresoras("x") == .fallo(.servidor))
    }
}
