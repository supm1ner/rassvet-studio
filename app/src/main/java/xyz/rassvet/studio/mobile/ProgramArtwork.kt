package xyz.rassvet.studio.mobile

import android.graphics.Bitmap
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.LinearGradient
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.graphics.Typeface
import android.text.TextPaint
import android.text.TextUtils
import com.pedro.encoder.input.gl.render.filters.`object`.ImageFilterRender
import kotlin.math.min

internal object ProgramArtwork {
    private const val W = 768
    private const val H = 432
    private const val INK = 0xfffaf4f1.toInt()
    private const val SOFT = 0xffb7bfcc.toInt()
    private const val GOLD = 0xffd8ac51.toInt()
    private const val RED = 0xffe26772.toInt()
    private const val DARK = 0xe5131720.toInt()

    fun filter(scene: Scene, chatVisible: Boolean, chat: List<ChatLine>, follows: List<Follow>, channel: String, alert: CenterAlert?, now: Long): ImageFilterRender {
        // This bitmap passes through RootEncoder's GL program filter before the
        // encoded H.264 surface, not through an Android-only sibling overlay.
        val img = Bitmap.createBitmap(W, H, Bitmap.Config.ARGB_8888)
        val c = Canvas(img)
        val p = Paint(Paint.ANTI_ALIAS_FLAG)
        if (scene != Scene.CAMERA) slate(c,p,scene)
        if (follows.isNotEmpty()) recent(c,p,follows.take(5))
        if (chatVisible) drawChat(c,p,chat.takeLast(4),channel)
        if (alert != null && now < alert.until) drawAlert(c,p,alert,now)
        return ImageFilterRender().apply {
            setImage(img)
            setScale(100f,100f)
            setPosition(0f,0f)
        }
    }

    private fun slate(c: Canvas, p: Paint, scene: Scene) {
        p.shader = LinearGradient(0f,0f,W.toFloat(),H.toFloat(),
            intArrayOf(0xff25141c.toInt(),0xff132740.toInt(),0xff121414.toInt()),null,Shader.TileMode.CLAMP)
        c.drawRect(0f,0f,W.toFloat(),H.toFloat(),p)
        p.shader = null
        p.color=0x40a4212b
        c.drawCircle(654f,72f,185f,p)
        p.color=0x28d8ac51
        c.drawCircle(70f,440f,156f,p)
        box(c,p,333f,91f,435f,154f,18f,0xffa4212b.toInt())
        text(c,"ЛИЦЕЙ 34",384f,129f,16f,INK,true,100f,true)
        text(c,scene.label,384f,230f,47f,INK,true,680f,true)
        text(c,if (scene==Scene.START) "Эфир начнётся через несколько минут" else "Скоро вернёмся в эфир",384f,271f,17f,SOFT,false,680f,true)
        text(c,"ЛИЦЕЙ 34 СТУДИЯ   /   КОСТРОМА",384f,395f,12f,GOLD,true,650f,true)
    }

    private fun drawChat(c: Canvas, p: Paint, rows: List<ChatLine>, room: String) {
        val x=484f
        val top=404f-(35+maxOf(1,rows.size)*26)
        box(c,p,x,top,748f,404f,15f,DARK)
        box(c,p,x+12f,top+14f,x+16f,top+25f,2f,RED)
        text(c,"ЧАТ  ·  #$room",x+23f,top+24f,13f,INK,true,225f)
        if(rows.isEmpty())text(c,"Пока нет сообщений",x+13f,top+48f,13f,SOFT,false,225f)
        rows.forEachIndexed { index,row ->
            val y=top+48+index*26
            text(c,row.login,x+13f,y,12f,GOLD,true,78f)
            text(c,row.text,x+91f,y,14f,INK,false,156f)
        }
    }

    private fun recent(c: Canvas, p: Paint, rows: List<Follow>) {
        val x=23f
        val h=55+rows.size*18
        box(c,p,x,22f,200f,h.toFloat(),14f,DARK)
        text(c,"ПОСЛЕДНИЕ ПОДПИСКИ",x+14,43f,11f,GOLD,true,158f)
        rows.forEachIndexed { n,row ->
            p.color=if(n==0) RED else SOFT
            c.drawCircle(x+16,57f+n*18,2.1f,p)
            text(c,row.name,x+26,61f+n*18,13f,INK,n==0,143f)
        }
    }

    private fun drawAlert(c: Canvas, p: Paint, a: CenterAlert, now: Long) {
        val fraction=min(1f,(min(now-a.from,a.until-now).coerceAtLeast(0L) / 420f))
        val scale = .94f+.06f*fraction
        c.save()
        c.scale(scale,scale,384f,216f)
        val opacity=(fraction*255).toInt().coerceIn(0,255)
        fun shaded(color:Int) = (color and 0xffffff) or (opacity shl 24)
        box(c,p,177f,151f,591f,281f,23f,shaded(0x16141b))
        box(c,p,196f,171f,224f,177f,3f,shaded(GOLD))
        text(c,a.title,384f,212f,28f,shaded(INK),true,381f,true)
        text(c,a.detail,384f,244f,16f,shaded(SOFT),false,370f,true)
        c.restore()
    }

    private fun box(c: Canvas,p: Paint,l:Float,t:Float,r:Float,b:Float,radius:Float,color:Int) {
        p.color=color
        c.drawRoundRect(RectF(l,t,r,b),radius,radius,p)
    }

    private fun text(c:Canvas,label:String,x:Float,y:Float,size:Float,color:Int,bold:Boolean,width:Float,center:Boolean=false) {
        val paint=TextPaint(Paint.ANTI_ALIAS_FLAG).apply {
            textSize=size
            this.color=color
            typeface=Typeface.create(if(bold) "sans-serif-medium" else "sans-serif", Typeface.NORMAL)
            textAlign=if(center) Paint.Align.CENTER else Paint.Align.LEFT
        }
        val s=TextUtils.ellipsize(label,paint,width,TextUtils.TruncateAt.END)
        c.drawText(s,0,s.length,x,y,paint)
    }
}
