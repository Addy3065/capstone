package expo.modules.emergency

import android.content.Intent
import android.net.Uri
import android.os.Build
import android.telephony.SmsManager
import android.telephony.SubscriptionManager
import expo.modules.kotlin.exception.CodedException
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class EmergencyModule : Module() {
  private val context
    get() = appContext.reactContext ?: throw CodedException("NO_CONTEXT", "App context unavailable", null)

  private fun smsManager(): SmsManager {
    val sub = SubscriptionManager.getDefaultSmsSubscriptionId()
    return if (Build.VERSION.SDK_INT >= 31) {
      val base = context.getSystemService(SmsManager::class.java)
      if (sub != SubscriptionManager.INVALID_SUBSCRIPTION_ID) base.createForSubscriptionId(sub) else base
    } else {
      @Suppress("DEPRECATION")
      if (sub != SubscriptionManager.INVALID_SUBSCRIPTION_ID) SmsManager.getSmsManagerForSubscriptionId(sub)
      else SmsManager.getDefault()
    }
  }

  override fun definition() = ModuleDefinition {
    Name("Emergency")

    // Sends the text to every number in the background. Returns how many were handed to the radio.
    AsyncFunction("sendSms") { phones: List<String>, body: String ->
      val sms = smsManager()
      val parts = sms.divideMessage(body)
      var sent = 0
      for (phone in phones) {
        try {
          sms.sendMultipartTextMessage(phone, null, parts, null, null)
          sent++
        } catch (e: Exception) {
          // Try the next number.
        }
      }
      if (sent == 0 && phones.isNotEmpty()) throw CodedException("SMS_FAILED", "No SMS could be sent", null)
      sent
    }

    // Starts the call straight away (needs CALL_PHONE), no dialer step.
    AsyncFunction("call") { phone: String ->
      val intent = Intent(Intent.ACTION_CALL, Uri.fromParts("tel", phone, null))
      intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      context.startActivity(intent)
      true
    }
  }
}
