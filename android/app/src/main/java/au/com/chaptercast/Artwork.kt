package au.com.chaptercast

import androidx.compose.foundation.Canvas
import androidx.compose.runtime.Composable
import androidx.compose.ui.Modifier
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.drawscope.clipRect
import kotlin.math.sin

// A small linocut landscape. Keep the skyline high enough for the player title below.
@Composable
fun Coast(modifier: Modifier) {
    Canvas(modifier) {
        clipRect {
            val w = size.width
            val h = size.height
            val ink = Color(0xff133d38)
            val light = Color(0xffffe1a8)
            fun point(x: Float, y: Float) = Offset(x * w, y * h)
            fun land(colour: Color, vararg points: Pair<Float, Float>) {
                val path = Path()
                points.forEachIndexed { i, (x, y) ->
                    if (i == 0) path.moveTo(x*w, y*h) else path.lineTo(x*w, y*h)
                }
                path.close()
                drawPath(path, colour)
            }
            drawRect(Color(0xffefb27d))
            drawCircle(light, minOf(w*.119f, h*.234f), point(.66f,.40f))
            land(Color(0xffcc805b), 0f to .34f, .24f to .48f, .36f to .43f, .58f to .62f,
                .78f to .58f, .97f to .39f, 1f to .42f, 1f to .7f, 0f to .7f)
            land(Color(0xff578479), 0f to .52f, .26f to .64f, .46f to .58f, .63f to .69f,
                .84f to .55f, 1f to .49f, 1f to .72f, 0f to .72f)
            drawRect(Color(0xff84aa97), Offset(0f,.69f*h), Size(w,h*.31f))
            repeat(28) { i ->
                val y = .70f + i*.011f
                val x = .66f + .05f*sin(i*2f)
                drawLine(light, point(x-.045f,y), point(x+.036f,y), h*.006f)
                val u = ((i*37)%100)*.01f
                drawLine(Color(0xff47847a), point(u,y), point(u+.08f,y), h*.006f)
            }
            land(ink, 0f to .47f, .19f to .56f, .29f to .71f, .40f to .77f, .45f to .88f,
                .57f to 1f, 0f to 1f)
            land(ink, .74f to 1f, .84f to .87f, .93f to .85f, 1f to .73f, 1f to 1f)
            repeat(16) { i ->
                val x = i*.017f
                val y = .54f + x*.5f
                val height = (.23f+.1f*sin(4f*i)) * (1f-2.7f*x)
                repeat(3) { j ->
                    val top = y-height+j*height*.22f
                    val dx = height*(.08f+j*.03f)
                    land(ink,x to top,x-dx to top+height*.6f,x+dx to top+height*.6f)
                }
            }
            // Lighthouse and lantern
            land(light, .273f to .32f, .303f to .32f, .324f to .73f, .252f to .69f)
            land(ink, .273f to .32f, .286f to .32f, .276f to .72f, .252f to .69f)
            drawRect(ink, point(.264f,.24f), Size(w*.048f,h*.098f))
            drawRect(light, point(.284f,.253f), Size(w*.022f,h*.052f))
            land(ink,.253f to .24f,.288f to .17f,.323f to .24f)
            repeat(3) { i ->
                val x = .43f+i*.05f
                val y = .24f-.08f*sin(i*2f)
                drawLine(ink,point(x,y),point(x+.013f,y+.028f),h*.009f)
                drawLine(ink,point(x+.013f,y+.028f),point(x+.034f,y-.007f),h*.009f)
            }
        }
    }
}
