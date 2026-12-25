package com.forge.receiver.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.bouncycastle.crypto.params.Ed25519PrivateKeyParameters
import org.bouncycastle.crypto.signers.Ed25519Signer
import java.security.KeyStore
import java.security.MessageDigest
import java.security.SecureRandom
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Persistent receiver identity. The Ed25519 seed is AES-GCM wrapped by an Android Keystore key. */
class DeviceIdentity private constructor(
    private val privateSeed: ByteArray,
    val publicKeyBytes: ByteArray
) {
    val publicKey: String = base64Url(publicKeyBytes)
    val deviceId: String = MessageDigest.getInstance("SHA-256")
        .digest(publicKeyBytes).take(16).joinToString("") { "%02x".format(it) }

    fun sign(message: ByteArray): String {
        val signer = Ed25519Signer()
        signer.init(true, Ed25519PrivateKeyParameters(privateSeed, 0))
        signer.update(message, 0, message.size)
        return base64Url(signer.generateSignature())
    }

    companion object {
        private const val PREFS = "forge.receiver.identity.v1"
        private const val KEY_ALIAS = "forge.receiver.identity.wrap.v1"

        fun load(context: Context): DeviceIdentity {
            val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
            val publicEncoded = prefs.getString("public", null)
            val encryptedEncoded = prefs.getString("private_ciphertext", null)
            val ivEncoded = prefs.getString("private_iv", null)

            if (publicEncoded == null && encryptedEncoded == null && ivEncoded == null) {
                val privateKey = Ed25519PrivateKeyParameters(SecureRandom())
                val seed = privateKey.encoded
                val public = privateKey.generatePublicKey().encoded
                val encrypted = encrypt(context, seed)
                val saved = prefs.edit()
                    .putString("public", base64Url(public))
                    .putString("private_ciphertext", Base64.encodeToString(encrypted.first, Base64.NO_WRAP))
                    .putString("private_iv", Base64.encodeToString(encrypted.second, Base64.NO_WRAP))
                    .commit()
                check(saved) { "Could not persist FORGE device identity" }
                return DeviceIdentity(seed, public)
            }

            // A partially written or undecryptable identity is an error, never a reason to silently
            // generate a new device ID that would strand the host's existing pairing permission.
            require(!publicEncoded.isNullOrBlank() && !encryptedEncoded.isNullOrBlank() && !ivEncoded.isNullOrBlank()) {
                "FORGE device identity is incomplete; refusing silent replacement"
            }
            val public = decodeBase64Url(publicEncoded)
            require(public.size == 32) { "FORGE public identity key is malformed" }
            val encrypted = Base64.decode(encryptedEncoded, Base64.NO_WRAP)
            val iv = Base64.decode(ivEncoded, Base64.NO_WRAP)
            val seed = decrypt(context, encrypted, iv)
            require(seed.size == 32) { "FORGE private identity key is malformed" }
            val derived = Ed25519PrivateKeyParameters(seed, 0).generatePublicKey().encoded
            require(MessageDigest.isEqual(public, derived)) {
                "FORGE identity public/private key mismatch; refusing silent replacement"
            }
            return DeviceIdentity(seed, public)
        }

        private fun encrypt(context: Context, clear: ByteArray): Pair<ByteArray, ByteArray> {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.ENCRYPT_MODE, wrappingKey(context))
            return cipher.doFinal(clear) to cipher.iv
        }

        private fun decrypt(context: Context, encrypted: ByteArray, iv: ByteArray): ByteArray {
            require(iv.size == 12) { "FORGE identity IV is malformed" }
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, wrappingKey(context), GCMParameterSpec(128, iv))
            return cipher.doFinal(encrypted)
        }

        private fun wrappingKey(context: Context): SecretKey {
            val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
            val existing = store.getKey(KEY_ALIAS, null) as? SecretKey
            if (existing != null) return existing
            val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
            generator.init(
                KeyGenParameterSpec.Builder(
                    KEY_ALIAS,
                    KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
                )
                    .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                    .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                    .setKeySize(256)
                    .setRandomizedEncryptionRequired(true)
                    .build()
            )
            return generator.generateKey()
        }

        private fun base64Url(bytes: ByteArray): String = Base64.encodeToString(
            bytes,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )

        private fun decodeBase64Url(value: String): ByteArray = Base64.decode(
            value,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
    }
}

fun verifyEd25519(publicKeyBase64Url: String, message: ByteArray, signatureBase64Url: String): Boolean {
    return try {
        val publicKey = Base64.decode(
            publicKeyBase64Url,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
        val signature = Base64.decode(
            signatureBase64Url,
            Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING
        )
        if (publicKey.size != 32 || signature.size != 64) return false
        val verifier = Ed25519Signer()
        verifier.init(false, org.bouncycastle.crypto.params.Ed25519PublicKeyParameters(publicKey, 0))
        verifier.update(message, 0, message.size)
        verifier.verifySignature(signature)
    } catch (_: Exception) {
        false
    }
}
