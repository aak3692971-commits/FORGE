package com.forge.receiver.network

import android.content.Context
import android.net.ConnectivityManager
import android.net.NetworkCapabilities
import android.net.wifi.WifiManager
import org.json.JSONObject
import java.net.DatagramPacket
import java.net.DatagramSocket
import java.net.Inet4Address
import java.net.InetAddress
import java.net.NetworkInterface
import java.net.SocketTimeoutException

/** Where a paired PC answered on the local network. */
data class DiscoveredHost(val address: String, val port: Int)

/** A FORGE PC that answered a broadcast and told us its certificate fingerprint, so a PIN is enough to pair with it. */
data class DiscoveredPc(val address: String, val port: Int, val hostId: String, val fingerprint: String)

/**
 * Finds the paired PC on the local network by asking it, so a new router-assigned address
 * does not break reconnecting. The PC answers a small UDP broadcast with its public device id and port.
 * The reply holds no secret and is not trusted by itself: the phone only accepts an answer carrying the id it paired with,
 * and the connection that follows still has to match the pinned certificate and the signed handshake.
 */
object LanDiscovery {
    const val DISCOVERY_PORT = 48601
    private const val PROBE = "FORGE-DISCOVER/1"

    /** Validate one reply. [sourceAddress] is where the datagram came from, which is the address to connect to. */
    fun parseReply(payload: String, expectedHostId: String, sourceAddress: String): DiscoveredHost? {
        if (payload.length > 256) return null
        return try {
            val o = JSONObject(payload)
            if (o.optInt("forge", 0) != 1) return null
            if (!o.optString("id").equals(expectedHostId, ignoreCase = true)) return null
            val port = o.optInt("port", -1)
            if (port !in 1..65535) return null
            // Only private home/office addresses are believable answers to a LAN broadcast.
            if (!PairingConfig.isIpv4(sourceAddress) || !PairingConfig.isHomeNetworkAddress(sourceAddress)) return null
            DiscoveredHost(sourceAddress, port)
        } catch (_: Exception) {
            null
        }
    }

    /**
     * Validate a reply from a PC we have NOT paired with yet. It must carry a device id, a port and a
     * 64-character certificate fingerprint. The phone later pins that fingerprint, and the PC still has to
     * accept the PIN, so a wrong or fake answer cannot finish pairing without the PIN.
     */
    fun parseAnyReply(payload: String, sourceAddress: String): DiscoveredPc? {
        if (payload.length > 256) return null
        return try {
            val o = JSONObject(payload)
            if (o.optInt("forge", 0) != 1) return null
            val id = o.optString("id").lowercase()
            val fp = o.optString("fp").replace(":", "").lowercase()
            val port = o.optInt("port", -1)
            if (!Regex("^[a-f0-9]{32}$").matches(id) || !Regex("^[a-f0-9]{64}$").matches(fp) || port !in 1..65535) return null
            if (!PairingConfig.isIpv4(sourceAddress) || !PairingConfig.isHomeNetworkAddress(sourceAddress)) return null
            DiscoveredPc(sourceAddress, port, id, fp)
        } catch (_: Exception) {
            null
        }
    }

    fun isOnLocalNetwork(context: Context): Boolean {
        return try {
            val cm = context.getSystemService(Context.CONNECTIVITY_SERVICE) as? ConnectivityManager ?: return false
            val network = cm.activeNetwork ?: return false
            val caps = cm.getNetworkCapabilities(network) ?: return false
            caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI) || caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)
        } catch (_: Exception) {
            false
        }
    }

    /** Blocking, up to [timeoutMs]. Call it off the main thread. Returns null when the PC does not answer. */
    fun find(context: Context, hostId: String, timeoutMs: Long = 1500L): DiscoveredHost? =
        probe(context, timeoutMs, stopAtFirst = true) { text, source -> parseReply(text, hostId, source) }.firstOrNull()

    /**
     * Every FORGE PC on this Wi-Fi that answers within [timeoutMs] (one entry per device id). Used for PIN-only pairing.
     * Blocking: call it off the main thread.
     */
    fun findAll(context: Context, timeoutMs: Long = 1800L): List<DiscoveredPc> =
        probe(context, timeoutMs, stopAtFirst = false) { text, source -> parseAnyReply(text, source) }
            .distinctBy { it.hostId }

    private fun <T> probe(context: Context, timeoutMs: Long, stopAtFirst: Boolean, accept: (String, String) -> T?): List<T> {
        if (!isOnLocalNetwork(context)) return emptyList()
        var lock: WifiManager.MulticastLock? = null
        var socket: DatagramSocket? = null
        val results = ArrayList<T>()
        try {
            try {
                val wifi = context.applicationContext.getSystemService(Context.WIFI_SERVICE) as? WifiManager
                lock = wifi?.createMulticastLock("forge-discovery")?.apply { setReferenceCounted(false); acquire() }
            } catch (_: Exception) {
                lock = null
            }
            val sock = DatagramSocket()
            sock.broadcast = true
            socket = sock
            val probeBytes = PROBE.toByteArray(Charsets.UTF_8)
            val targets = broadcastTargets()
            val sendProbes = {
                targets.forEach { target ->
                    try { sock.send(DatagramPacket(probeBytes, probeBytes.size, target, DISCOVERY_PORT)) } catch (_: Exception) {}
                }
            }
            val deadline = System.currentTimeMillis() + timeoutMs
            var nextResend = System.currentTimeMillis() + 500L
            val buffer = ByteArray(512)
            sendProbes()
            while (System.currentTimeMillis() < deadline) {
                val now = System.currentTimeMillis()
                if (now >= nextResend) { sendProbes(); nextResend = now + 500L }
                sock.soTimeout = minOf(200L, deadline - now).toInt().coerceAtLeast(1)
                val packet = DatagramPacket(buffer, buffer.size)
                try {
                    sock.receive(packet)
                } catch (_: SocketTimeoutException) {
                    continue
                }
                val source = (packet.address as? Inet4Address)?.hostAddress ?: continue
                val found = accept(String(packet.data, 0, packet.length, Charsets.UTF_8), source)
                if (found != null) {
                    results.add(found)
                    if (stopAtFirst) return results
                }
            }
            return results
        } catch (_: Exception) {
            return results
        } finally {
            try { socket?.close() } catch (_: Exception) {}
            try { lock?.release() } catch (_: Exception) {}
        }
    }

    private fun broadcastTargets(): List<InetAddress> {
        val out = LinkedHashSet<InetAddress>()
        try {
            NetworkInterface.getNetworkInterfaces()?.toList()?.forEach { nif ->
                if (nif.isUp && !nif.isLoopback) nif.interfaceAddresses.forEach { ia -> ia.broadcast?.let { out.add(it) } }
            }
        } catch (_: Exception) {}
        try { out.add(InetAddress.getByName("255.255.255.255")) } catch (_: Exception) {}
        return out.toList()
    }
}
