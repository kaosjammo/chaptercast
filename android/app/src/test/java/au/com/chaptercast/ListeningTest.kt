package au.com.chaptercast

import org.junit.Assert.*
import org.junit.Test

class ListeningTest {
    @Test fun requirePrivateServer() {
        val server = "https://studio.tail.ts.net:8448"
        assertEquals(server, serverOrigin(" $server/ "))
        for (invalid in listOf("http://studio.tail.ts.net", "$server/api", "$server?q=1", "$server#frag",
            "https://tail.ts.net.example.com", "https://user@studio.tail.ts.net", "https://studio.tail.ts.net:65536",
            "http://127.0.0.1:18773")) assertNull(serverOrigin(invalid))
        assertNotNull(serverOrigin("http://127.0.0.1:18773", true))
    }

    @Test fun supportedShareLinksOnly() {
        val url = "https://www.notion.so/Title-00000000000000000000000000000001?pvs=4"
        assertEquals(url, sharedLink("A page\n($url)"))
        assertNull(sharedLink("https://www.notion.so.example.com/abc"))
        assertNull(sharedLink("https://notion.so@example.com/abc"))
        assertNull(sharedLink("A plain note"))
    }

    @Test fun durationShowsHoursAndLeadingZeroes() {
        assertEquals("0:00", clock(-1))
        assertEquals("1:03", clock(63999))
        assertEquals("1:03:04", clock(3784000))
    }

    @Test fun streamUsesOnlySelectedServerAndJob() {
        val book = Recording(123, 456, "Story", "bf_emma", "completed", 1.0, "opus", 1000)
        assertTrue(book.ready)
        assertEquals("123/456", book.key)
        assertEquals("https://host.tail.ts.net/api/jobs/456/outputs/opus?inline=true",
            book.audio("https://host.tail.ts.net"))
        assertFalse(book.copy(format = null).ready)
        assertFalse(book.copy(state = "running").ready)
    }

    @Test fun sharedDraftDoesNotUseTheBodyAsTitle() {
        val text = "A draft that should stay out of the title."
        assertEquals("Shared text", Selection(text, " ").displayTitle)
        assertEquals("The river", Selection(text, " The river ").displayTitle)
    }
}
