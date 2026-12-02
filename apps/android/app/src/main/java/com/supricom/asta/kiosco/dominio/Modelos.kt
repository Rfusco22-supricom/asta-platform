package com.supricom.asta.kiosco.dominio

import kotlinx.serialization.KSerializer
import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.descriptors.PrimitiveKind
import kotlinx.serialization.descriptors.PrimitiveSerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder

/**
 * Lo que devuelve la API pública del recomendador (#39). Los nombres de los
 * campos son los del JSON; ver `packages/shared-types/src/recommender.ts`.
 */

@Serializable
data class Impresora(val id: Int, val marca: String, val nombre: String)

/**
 * La existencia de un producto. El contrato avisa de que pueden llegar valores
 * nuevos y pide tratarlos como `agotado`: con el enum normal, uno desconocido
 * hacía fallar la lectura de TODA la respuesta y la tablet no enseñaba nada.
 */
@Serializable(with = EstadoStockSerializer::class)
enum class EstadoStock(val valor: String) {
    DISPONIBLE("disponible"),
    BAJO("bajo"),
    AGOTADO("agotado"),
    ;

    companion object {
        fun de(valor: String): EstadoStock = entries.firstOrNull { it.valor == valor } ?: AGOTADO
    }
}

object EstadoStockSerializer : KSerializer<EstadoStock> {
    override val descriptor = PrimitiveSerialDescriptor("EstadoStock", PrimitiveKind.STRING)
    override fun serialize(encoder: Encoder, value: EstadoStock) = encoder.encodeString(value.valor)
    override fun deserialize(decoder: Decoder): EstadoStock = EstadoStock.de(decoder.decodeString())
}

@Serializable
data class Cartucho(
    val marca: String,
    val codigo: String,
    val tipo: String,
    val color: String? = null,
    val rendimientoPaginas: Int? = null,
    /** Botella de tinta (EcoTank, Smart Tank…) y no cartucho. `false` si el servidor no lo dice. */
    val botella: Boolean = false,
)

@Serializable
data class ProductoCompatible(
    val id: Int,
    val templateId: Int,
    val sku: String? = null,
    val nombre: String,
    /** `null` en las tablets sin almacén (las de clientes): solo compatibilidades. */
    val stock: EstadoStock? = null,
    val tipo: Tipo,
    val cartuchos: List<Cartucho>,
) {
    @Serializable
    enum class Tipo {
        @SerialName("original") ORIGINAL,
        @SerialName("compatible") COMPATIBLE,
    }
}

@Serializable
data class Busqueda(
    val impresoras: List<Impresora>,
    val sugerencias: List<Impresora>,
    /** Para enlazar búsqueda, impresora y producto en la telemetría (#43). */
    val busquedaId: String?,
)
