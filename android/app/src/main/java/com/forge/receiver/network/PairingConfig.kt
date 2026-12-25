package com.forge.receiver.network

import android.content.Context
import android.net.Uri

/** Data carried by the desktop's forge://pair link. */
data class PairingConfig(
    val addresses: List<String>,
    val port: Int,
    val fingerprintSha256: String,
    val hostDeviceId: String,
    val pin: String?,
    val hostPublicKey: String? = null,
    /** Optional "name:port" entries that reach the PC from outside the home network. Tried only after the home addresses. */
    val awayAddresses: List<String> = emptyList()
) {
    fun withTrustedHost(publicKey: String): PairingConfig = copy(pin = null, hostPublicKey = publicKey)
    fun withPin(value: String): PairingConfig {
        require(PIN.matches(value)) { "The pairing PIN must be 6 digits" }
        return copy(pin = value)
    }

    companion object {
        private val DEVICE_ID = Regex("^[a-f0-9]{32}$")
        private val FINGERPRINT = Regex("^[a-f0-9]{64}$")
        val PIN = Regex("^\\d{6}$")
        private val AWAY = Regex("^(?:[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?)(?::\\d{1,5})?$", RegexOption.IGNORE_CASE)
        private val IPV4 = Regex("^(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})\\.(\\d{1,3})$")

        fun parse(raw: String): PairingConfig {
            val uri = Uri.parse(raw.trim())
            require(uri.scheme == "forge" && uri.host == "pair") { "Paste a valid FORGE pairing link" }
            val addresses = requireNotNull(uri.getQueryParameter("host"))
                .split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct()
            require(addresses.isNotEmpty() && addresses.size <= 8 && addresses.all(::isIpv4)) {
                "The pairing link has no valid PC network address"
            }
            val port = requireNotNull(uri.getQueryParameter("port")) { "Pairing link is missing its port" }.toIntOrNull()
            require(port != null && port in 1..65535) { "Pairing link has an invalid port" }
            val fingerprint = requireNotNull(uri.getQueryParameter("fp")) { "Pairing link is missing its certificate fingerprint" }
                .replace(":", "").lowercase()
            require(FINGERPRINT.matches(fingerprint)) { "Pairing link has an invalid certificate fingerprint" }
            val hostId = requireNotNull(uri.getQueryParameter("id")) { "Pairing link is missing its host identity" }.lowercase()
            require(DEVICE_ID.matches(hostId)) { "Pairing link has an invalid host identity" }
            // The PIN may be absent from the link; the user then types the 6 digits shown on the PC.
            val pin = uri.getQueryParameter("pin")?.trim()?.takeIf { it.isNotEmpty() }
            require(pin == null || PIN.matches(pin)) { "Pairing link has an invalid pairing PIN" }
            val away = (uri.getQueryParameter("away") ?: "").split(',').map { it.trim() }.filter { it.isNotEmpty() }.distinct().take(4)
            require(away.all { isValidAway(it) }) { "The pairing link has an invalid outside address" }
            return PairingConfig(addresses, port, fingerprint, hostId, pin, null, away)
        }

        fun isValidAway(value: String): Boolean {
            if (!AWAY.matches(value)) return false
            val port = value.substringAfter(':', "").toIntOrNull()
            return value.indexOf(':') < 0 || (port != null && port in 1..65535)
        }

        /** True for addresses that only exist inside a home or office network (the phone is "at home" when one answers). */
        fun isHomeNetworkAddress(value: String): Boolean {
            val m = IPV4.matchEntire(value) ?: return false
            val a = m.groupValues[1].toInt(); val b = m.groupValues[2].toInt()
            return a == 10 || (a == 192 && b == 168) || (a == 172 && b in 16..31)
        }

        fun isIpv4(value: String): Boolean {
            val match = IPV4.matchEntire(value) ?: return false
            return (1..4).all { match.groupValues[it].toIntOrNull()?.let { n -> n in 0..255 } == true }
        }
    }
}

object HostConfigStore {
    private const val PREFS = "forge.receiver.host.v1"

    fun save(context: Context, config: PairingConfig) {
        require(config.hostPublicKey != null) { "Cannot save an unverified host identity" }
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        check(prefs.edit()
            .putString("addresses", config.addresses.joinToString(","))
            .putInt("port", config.port)
            .putString("fingerprint", config.fingerprintSha256)
            .putString("host_id", config.hostDeviceId)
            .putString("host_public_key", config.hostPublicKey)
            .putString("away", config.awayAddresses.joinToString(","))
            .commit()) { "Could not save the paired PC" }
    }

    fun load(context: Context): PairingConfig? {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val addresses = prefs.getString("addresses", null) ?: return null
        val port = prefs.getInt("port", -1)
        val fingerprint = prefs.getString("fingerprint", null) ?: return null
        val hostId = prefs.getString("host_id", null) ?: return null
        val publicKey = prefs.getString("host_public_key", null) ?: return null
        val parsedAddresses = addresses.split(',').filter { it.isNotBlank() }
        if (port !in 1..65535 || parsedAddresses.isEmpty() || parsedAddresses.any { !PairingConfig.isIpv4(it) }) return null
        if (!Regex("^[a-f0-9]{64}$").matches(fingerprint) || !Regex("^[a-f0-9]{32}$").matches(hostId)) return null
        val away = (prefs.getString("away", "") ?: "").split(',').filter { it.isNotBlank() && PairingConfig.isValidAway(it) }.take(4)
        return PairingConfig(parsedAddresses, port, fingerprint, hostId, null, publicKey, away)
    }

    fun clear(context: Context) = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().commit()
}
