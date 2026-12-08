package app.metevo.wallet.localelink

import android.content.Context
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.net.NetworkRequest
import android.net.wifi.p2p.WifiP2pGroup
import android.net.wifi.p2p.WifiP2pManager
import android.util.Log
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.io.PrintWriter
import java.net.BindException
import java.net.InetAddress
import java.net.InetSocketAddress
import java.net.ServerSocket
import java.net.Socket
import java.util.concurrent.CountDownLatch
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicReference
import javax.net.SocketFactory

/** Credentials of the live Android Wi-Fi Direct group created by the receiver. */
data class FormedLocalLinkGroup(
    val ssid: String,
    val passphrase: String,
)

/**
 * Owns the receiver-side hardware lifecycle: the Wi-Fi Direct group (the
 * 2.4 GHz P2P group owner on the 192.168.49.x subnet) and the invoice
 * socket server. Every method is safe to call after teardown; stop() is
 * idempotent and releases everything the receive flow acquired.
 */
class MetevoLocalLinkServer(private val context: Context) {
    companion object {
        private const val TAG = "MetevoLocalLink"
        /** Wi-Fi Direct group owners address the group at this fixed subnet. */
        const val GROUP_OWNER_ADDRESS = "192.168.49.1"
    }

    private val manager = context.getSystemService(Context.WIFI_P2P_SERVICE) as WifiP2pManager
    private val channel: WifiP2pManager.Channel =
        manager.initialize(context, context.mainLooper, null)
    private val executor: ExecutorService = Executors.newCachedThreadPool()

    private var serverSocket: ServerSocket? = null
    private val acquiredNetwork = AtomicReference<Network?>(null)
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var groupFormed = false

    /** Creates the Wi-Fi Direct group and waits until its SSID and passphrase are ready. */
    fun createGroup(timeoutMs: Long): FormedLocalLinkGroup? {
        // Clear any lingering P2P group from a previous session so createGroup does not hit BUSY (2).
        val clearLatch = CountDownLatch(1)
        manager.removeGroup(channel, object : WifiP2pManager.ActionListener {
            override fun onSuccess() { clearLatch.countDown() }
            override fun onFailure(reason: Int) { clearLatch.countDown() }
        })
        clearLatch.await(1_000L, TimeUnit.MILLISECONDS)

        val busyRetry = AtomicReference<Boolean>(false)
        fun requestCreate() {
            manager.createGroup(channel, object : WifiP2pManager.ActionListener {
                override fun onSuccess() {
                    Log.d(TAG, "Wi-Fi Direct group creation started")
                }

                override fun onFailure(reason: Int) {
                    Log.w(TAG, "Wi-Fi Direct group creation failed: $reason")
                    if (reason == WifiP2pManager.BUSY) {
                        busyRetry.set(true)
                    }
                }
            })
        }
        requestCreate()
        // The group needs a moment to negotiate; poll group info until SSID and passphrase exist.
        val deadline = System.currentTimeMillis() + timeoutMs
        var retriedBusy = false
        while (System.currentTimeMillis() < deadline) {
            if (busyRetry.getAndSet(false) && !retriedBusy) {
                retriedBusy = true
                Thread.sleep(600)
                requestCreate()
            }
            val infoRef = AtomicReference<FormedLocalLinkGroup?>(null)
            val latch = CountDownLatch(1)
            manager.requestGroupInfo(channel) { group: WifiP2pGroup? ->
                val ssid = group?.networkName
                val pass = group?.passphrase
                if (!ssid.isNullOrEmpty() && !pass.isNullOrEmpty()) {
                    groupFormed = true
                    infoRef.set(FormedLocalLinkGroup(ssid, pass))
                }
                latch.countDown()
            }
            latch.await(1_000L, TimeUnit.MILLISECONDS)
            val formed = infoRef.get()
            if (formed != null) {
                return formed
            }
            Thread.sleep(250)
        }
        return null
    }

    /** Opens the invoice socket server on the P2P interface (retries briefly while 192.168.49.1 comes up). */
    @Throws(IOException::class)
    fun startSocketServer(port: Int) {
        check(serverSocket == null) { "socket server already running" }
        val bindAddress = InetAddress.getByName(GROUP_OWNER_ADDRESS)
        var socket: ServerSocket? = null
        var lastError: IOException? = null
        for (attempt in 0 until 8) {
            try {
                socket = ServerSocket(port, 8, bindAddress)
                break
            } catch (cause: BindException) {
                lastError = cause
                Thread.sleep(250)
            }
        }
        val opened = socket ?: throw (lastError ?: IOException("could not bind $GROUP_OWNER_ADDRESS:$port"))
        serverSocket = opened
        executor.execute {
            while (!opened.isClosed) {
                try {
                    val client = opened.accept()
                    executor.execute { serveClient(client) }
                } catch (ignored: IOException) {
                    // Socket closed by stop(): the loop exits.
                    break
                }
            }
        }
    }

    /** One request line in (`fetch <sessionId>`), one response line out. */
    private fun serveClient(client: Socket) {
        try {
            client.soTimeout = 5_000
            val reader = BufferedReader(InputStreamReader(client.inputStream))
            val line = reader.readLine()?.trim() ?: ""
            val expected = LocalLinkState.servedInvoice.get()
            val sessionId = line.removePrefix("fetch ").trim()
            val writer = PrintWriter(client.outputStream, false)
            val answer =
                if (expected != null && sessionId == expected.sessionId) {
                    expected.invoice
                } else {
                    "error unknown session"
                }
            writer.print(answer + "\n")
            writer.flush()
        } catch (ignored: IOException) {
            Log.d(TAG, "client connection dropped")
        } finally {
            try {
                client.close()
            } catch (ignored: IOException) {
                // Already closed.
            }
        }
    }

    /**
     * Payer side: joins the receiver's group with the credentials read
     * from the NFC tag (Android 10+ WifiNetworkSpecifier; the group is a
     * WPA2 network). Resolves once the network is available.
     */
    fun connectToGroup(ssid: String, password: String, timeoutMs: Long): Boolean {
        val connectivity =
            context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
        val specifier = android.net.wifi.WifiNetworkSpecifier.Builder()
            .setSsid(ssid)
            .setWpa2Passphrase(password)
            .build()
        val request = NetworkRequest.Builder()
            .addTransportType(NetworkCapabilities.TRANSPORT_WIFI)
            .removeCapability(NetworkCapabilities.NET_CAPABILITY_INTERNET)
            .setNetworkSpecifier(specifier)
            .build()
        val result = AtomicReference<Boolean>(null)
        val latch = CountDownLatch(1)
        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                acquiredNetwork.set(network)
                result.set(true)
                latch.countDown()
            }

            override fun onUnavailable() {
                result.set(false)
                latch.countDown()
            }
        }
        networkCallback = callback
        connectivity.requestNetwork(request, callback, timeoutMs.toInt())
        latch.await(timeoutMs + 2_000L, TimeUnit.MILLISECONDS)
        return result.get() == true
    }

    /** TCP fetch over the P2P link (payer side). */
    fun fetchInvoice(host: String, port: Int, sessionId: String, timeoutMs: Long): String {
        val network = acquiredNetwork.get()
        val socket: Socket =
            if (network != null) {
                val factory: SocketFactory = network.socketFactory
                factory.createSocket()
            } else {
                Socket()
            }
        socket.soTimeout = timeoutMs.toInt().coerceAtLeast(1)
        try {
            socket.connect(
                InetSocketAddress(InetAddress.getByName(host), port),
                timeoutMs.toInt().coerceAtLeast(1),
            )
            val writer = PrintWriter(socket.outputStream, false)
            writer.print("fetch $sessionId\n")
            writer.flush()
            val reader = BufferedReader(InputStreamReader(socket.inputStream))
            return reader.readLine() ?: throw IOException("empty response")
        } finally {
            try {
                socket.close()
            } catch (ignored: IOException) {
                // Already closed.
            }
        }
    }

    /**
     * Idempotent teardown: closes the server, releases the P2P group and
     * the requested network, clears served state. Safe in `finally`.
     */
    fun stop() {
        try {
            serverSocket?.close()
        } catch (ignored: IOException) {
            // Already closed.
        }
        serverSocket = null
        networkCallback?.let { callback ->
            val connectivity =
                context.getSystemService(Context.CONNECTIVITY_SERVICE) as ConnectivityManager
            try {
                connectivity.unregisterNetworkCallback(callback)
            } catch (ignored: IllegalArgumentException) {
                // Never registered or already unregistered.
            }
            networkCallback = null
        }
        acquiredNetwork.set(null)
        if (groupFormed) {
            manager.removeGroup(channel, null)
            groupFormed = false
        }
        LocalLinkState.clear()
        Log.d(TAG, "local link torn down")
    }
}
