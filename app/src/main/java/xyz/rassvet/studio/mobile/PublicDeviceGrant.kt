package xyz.rassvet.studio.mobile

import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import okhttp3.Call
import okhttp3.Callback
import okhttp3.FormBody
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.Response
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

internal object DeviceProtocol {
    const val ACTIVATE = "https://www.twitch.tv/activate"
    const val TYPE = "urn:ietf:params:oauth:grant-type:device_code"
    const val CHAT = "chat:read"
    const val FOLLOWERS = "moderator:read:followers"
    const val OWNER_KEY = "channel:read:stream_key"
    private val id = Regex("[A-Za-z0-9]{20,64}")
    private val userCode = Regex("[A-Z0-9-]{4,16}")
    private val deviceCode = Regex("[A-Za-z0-9._-]{12,256}")
    fun client(text: CharSequence) = text.toString().trim().takeIf { id.matches(it) }
    fun display(text:String)=text.takeIf { userCode.matches(it) }
    fun device(text:String)=text.takeIf { deviceCode.matches(it) }
    fun scopes(followers:Boolean, key:Boolean)=listOfNotNull(CHAT,FOLLOWERS.takeIf { followers },OWNER_KEY.takeIf { key })
    fun next(status:Int, error:String, seconds:Int): Int? =
        if(status!=400&&status!=429)null
        else when(error) {
            "authorization_pending" -> seconds
            "slow_down" -> (seconds+5).coerceAtMost(60)
            else -> null
        }
}

internal class PublicDeviceGrant(
    private val drawCode: (String) -> Unit,
    private val fail: (String) -> Unit,
    private val linked: (String, String, String, Boolean, Boolean) -> Unit,
) {
    private class Pending(val id:String,val room:String,val followers:Boolean,val key:Boolean,
        val display:String,val code:String,val expires:Long,var seconds:Int)
    private class Linked(val pending:Pending, val access:String)
    private val ui=Handler(Looper.getMainLooper())
    private val http=OkHttpClient.Builder().connectTimeout(6,TimeUnit.SECONDS).callTimeout(8,TimeUnit.SECONDS)
        .followRedirects(false).followSslRedirects(false).retryOnConnectionFailure(false).build()
    private var current:Call?=null
    private var pending:Pending?=null
    private var result:Linked?=null
    private var visible=false
    private var epoch=0L
    val isPending get()=current!=null||pending!=null||result!=null

    fun start(client:String, room:String, follows:Boolean, key:Boolean) {
        cancel()
        val g=epoch
        val form=FormBody.Builder().add("client_id",client).add("scopes",DeviceProtocol.scopes(follows,key).joinToString(" ")).build()
        send(g,"https://id.twitch.tv/oauth2/device",form) { status,obj ->
            val display=DeviceProtocol.display(obj?.optString("user_code").orEmpty())
            val code=DeviceProtocol.device(obj?.optString("device_code").orEmpty())
            val expires=obj?.optInt("expires_in",0) ?: 0
            val interval=obj?.optInt("interval",5)?.coerceIn(5,60) ?: 5
            if (status!=200||display==null||code==null||expires !in 30..1800) {
                cancel();fail("Twitch не выдал код. Проверьте Public Client ID.")
                return@send
            }
            pending=Pending(client,room,follows,key,display,code,SystemClock.elapsedRealtime()+expires*1000L,interval)
            if(visible){drawCode(display); pace(interval)}
        }
    }

    fun resume() {
        visible=true
        val saved=result
        if(saved!=null) {
            result=null;pending=null
            linked(saved.pending.id,saved.pending.room,saved.access,saved.pending.followers,saved.pending.key)
            return
        }
        pending?.let { drawCode(it.display); if(current==null)pace(it.seconds) }
    }
    fun pause() { visible=false;ui.removeCallbacks(poll) }
    fun cancel() { epoch++;current?.cancel();current=null;pending=null;result=null;ui.removeCallbacks(poll) }
    private fun pace(seconds:Int){ui.removeCallbacks(poll); if(visible)ui.postDelayed(poll,seconds*1000L)}
    private val poll=Runnable {
        val p=pending ?: return@Runnable
        if(!visible||current!=null)return@Runnable
        if(SystemClock.elapsedRealtime() >= p.expires) {
            cancel();fail("Код входа истёк. Запросите новый.");return@Runnable
        }
        val g=epoch
        val form=FormBody.Builder().add("client_id",p.id)
            .add("scopes",DeviceProtocol.scopes(p.followers,p.key).joinToString(" "))
            .add("device_code",p.code).add("grant_type",DeviceProtocol.TYPE).build()
        send(g,"https://id.twitch.tv/oauth2/token",form) { status,obj ->
            val access=ChatProtocol.token(obj?.optString("access_token").orEmpty())
            if(status==200 && access!=null){
                pending=null
                if(visible)linked(p.id,p.room,access,p.followers,p.key) else result=Linked(p,access)
            } else {
                val next=DeviceProtocol.next(status,obj?.optString("message").orEmpty(),p.seconds)
                if(next!=null){p.seconds=next;pace(next)}
                else { cancel();fail("Twitch не подтвердил вход. Запросите новый код."); }
            }
        }
    }
    private fun send(g:Long,url:String,form:FormBody,done:(Int,JSONObject?)->Unit) {
        val call=http.newCall(Request.Builder().url(url).post(form).build())
        current=call
        call.enqueue(object:Callback{
            override fun onFailure(call:Call,e:IOException){ui.post{if(g==epoch){current=null;done(0,null)}}}
            override fun onResponse(call:Call,response:Response){
                val code=response.code
                val payload=response.use {
                    runCatching {
                        val src=it.body?.source() ?: return@runCatching null
                        if(src.request(16_385))null else JSONObject(src.readUtf8())
                    }.getOrNull()
                }
                ui.post{if(g==epoch){current=null;done(code,payload)}}
            }
        })
    }
}
