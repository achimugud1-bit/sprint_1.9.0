package com.davidachimugu.sprintcommand;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.fail;

import android.os.SystemClock;
import androidx.test.core.app.ActivityScenario;
import androidx.test.ext.junit.runners.AndroidJUnit4;
import androidx.test.platform.app.InstrumentationRegistry;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import org.junit.Test;
import org.junit.runner.RunWith;

/** Run on a clean emulator/device with the bundled web assets synced to Android. */
@RunWith(AndroidJUnit4.class)
public class AppSmokeTest {
    @Test
    public void launchesBundledApp() throws InterruptedException {
        assertEquals("com.davidachimugu.sprintcommand",
                InstrumentationRegistry.getInstrumentation().getTargetContext().getPackageName());

        try (ActivityScenario<MainActivity> scenario = ActivityScenario.launch(MainActivity.class)) {
            long deadline = SystemClock.elapsedRealtime() + 15000;
            do {
                CountDownLatch probe = new CountDownLatch(1);
                AtomicBoolean ready = new AtomicBoolean(false);
                scenario.onActivity(activity -> activity.getBridge().getWebView().evaluateJavascript(
                        "location.hostname === 'localhost' && !!document.querySelector('#root main')",
                        result -> {
                            ready.set("true".equals(result));
                            probe.countDown();
                        }));
                if (probe.await(1, TimeUnit.SECONDS) && ready.get()) return;
                SystemClock.sleep(100);
            } while (SystemClock.elapsedRealtime() < deadline);
        }
        fail("The Capacitor WebView did not render the bundled Sprint Command shell");
    }
}
