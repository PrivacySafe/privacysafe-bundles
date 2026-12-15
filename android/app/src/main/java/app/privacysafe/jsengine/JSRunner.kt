/*
 Copyright (C) 2026 3NSoft Inc.

 This program is free software: you can redistribute it and/or modify it under
 the terms of the GNU General Public License as published by the Free Software
 Foundation, either version 3 of the License, or (at your option) any later
 version.

 This program is distributed in the hope that it will be useful, but
 WITHOUT ANY WARRANTY; without even the implied warranty of
 MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.
 See the GNU General Public License for more details.

 You should have received a copy of the GNU General Public License along with
 this program. If not, see <http://www.gnu.org/licenses/>.
*/
package app.privacysafe.jsengine

import android.annotation.SuppressLint
import android.content.Context
import android.util.Log
import android.webkit.WebView
import androidx.javascriptengine.IsolateStartupParameters
import androidx.javascriptengine.JavaScriptIsolate
import androidx.javascriptengine.JavaScriptSandbox
import androidx.javascriptengine.JavaScriptSandbox.JS_FEATURE_MESSAGE_PORTS
import androidx.javascriptengine.JavaScriptSandbox.JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER
import androidx.javascriptengine.JavaScriptSandbox.JS_FEATURE_WASM_COMPILATION
import androidx.javascriptengine.JavaScriptSandbox.JS_FEATURE_ISOLATE_MAX_HEAP_SIZE
import androidx.javascriptengine.JavaScriptSandbox.JS_FEATURE_ISOLATE_TERMINATION
import app.privacysafe.FnsForCoreInJS
import app.privacysafe.Notifications
import app.privacysafe.utils.execBlocking
import app.privacysafe.jsengine.ops.DisconnectFromCoreOp
import app.privacysafe.jsengine.ops.ListCoreObjPathOp
import app.privacysafe.provideCoreFnsToMountedFsProvider
import app.privacysafe.utils.appDataDir
import app.privacysafe.utils.migrateDataIfAnyOldPresent
import app.privacysafe.utils.readToString
import app.privacysafe.webview.GetAppResource
import app.privacysafe.webview.setup3NWeb
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.TimeoutCancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withTimeout
import java.io.InputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.ThreadPoolExecutor
import java.util.concurrent.atomic.AtomicBoolean
import kotlin.io.path.Path
import kotlin.time.Duration
import kotlin.time.Duration.Companion.milliseconds

private const val NUM_OF_CRYPTOR_THREADS = 4

@SuppressLint("RequiresFeature")
class JSRunner(
	ctx: Context,
	uiFns: FnsForCoreInJS,
	notifications: Notifications
) {

	/**
	 * At this moment only one JavaScriptSandbox can be created per Android app.
	 * Hence, we have one, and use different isolates for core and headless 3NWeb app components.
	 */
	private lateinit var jsBox: JavaScriptSandbox
	private lateinit var jsHas: JsHas

	private lateinit var core: CoreRunner
	private var whenCoreSet: CompletableDeferred<CoreRunner>? = CompletableDeferred()

	private val assets = ctx.assets
	private val executor = Executors.newCachedThreadPool() as ThreadPoolExecutor

	val scope = CoroutineScope(Dispatchers.Default)

	private val components = Components()

	// TODO commented out on report of failing on some GrapheneOS installations, with error about bad name inside
	//      guardian's library process.
	//      Does this constructor starts the process? If so, we may need to init it only when someone tries to
	//      connect to host in onion-verse.
	private val torProxy = null // TorProxy(ctx)

	init {
		ctx.migrateDataIfAnyOldPresent()

		executor.execute {
			try {
				jsBox = JavaScriptSandbox.createConnectedInstanceAsync(ctx).get()
				jsHas = JsHas(
					jsBox.isFeatureSupported(JS_FEATURE_MESSAGE_PORTS),
					jsBox.isFeatureSupported(JS_FEATURE_PROVIDE_CONSUME_ARRAY_BUFFER),
					jsBox.isFeatureSupported(JS_FEATURE_WASM_COMPILATION),
					jsBox.isFeatureSupported(JS_FEATURE_ISOLATE_MAX_HEAP_SIZE),
					jsBox.isFeatureSupported(JS_FEATURE_ISOLATE_TERMINATION)
				)
				Log.d("w3n", "jsHas is $jsHas")
				val appDataDir = ctx.appDataDir()
				core = CoreRunner(
					makeAndConfigureNewIsolate(jsHas), jsHas,
					makeCoreInjectedFns(
						uiFns, torProxy, { core.coreFns },
						Path(appDataDir), ctx,
						Executors.newFixedThreadPool(NUM_OF_CRYPTOR_THREADS),
						notifications
					),
					assets, executor, scope, appDataDir,
					ctx.packageManager.getPackageInfo(ctx.packageName, 0).versionName!!,
					"content://${ctx.packageName}.fs/"
				)
				whenCoreSet!!.complete(core)
				provideCoreFnsToMountedFsProvider(core.coreFns.mounts)
				whenCoreSet = null
			} catch (err: Throwable) {
				Log.e("w3n", "JSRunner.runner initialization error: \n${err.stackTraceToString()}")
				whenCoreSet?.completeExceptionally(err)
			}
		}
	}

	private fun makeAndConfigureNewIsolate(jsHas: JsHas): JavaScriptIsolate {
		val params = IsolateStartupParameters()
		params.maxEvaluationReturnSizeBytes = 256*1024*1024;
		params.maxHeapSizeBytes = 1024*1024*1024;
		val js = jsBox.createIsolate(params)
		return js
	}

	fun shutdown() {
		jsBox.close()
//		torProxy.shutdown()
		executor.shutdown()
	}

	suspend fun whenUserSignedIn(): String {
		whenInitialized()
		return core.coreFns.getSignedUserIdEventually()
	}

	suspend fun whenInitialized() {
		whenCoreSet?.await()
	}

	suspend fun isBundledApp(appDomain: String): Boolean {
		whenInitialized()
		return core.coreFns.isBundledApp(appDomain)
	}

	fun readBytesFromAppCodeFS(connectorId: String, path: String): InputStream {
		return core.coreFns.streamBytesFromAppCodeFS(connectorId, path)
	}

	fun makeAppGUIComponent(connectorId: String, appDomain: String, entrypoint: String): AppGUIComponentConnector {
		return components.makeAppGUIComponent(connectorId, appDomain, entrypoint)
	}

	fun getAppGUIComponent(connectorId: String): AppGUIComponent? {
		return components.find(connectorId) as? AppGUIComponent
	}

	fun findAndFocusOpenAppInstance(appDomain: String): Boolean {
		val connectors = components.findGUIFromApp(appDomain) ?: return false
		for (c in connectors) {
			c.focusActivity()
			return true
		}
		return false
	}

	suspend fun findAndCloseOpenedAppInstances(appDomain: String) {
		val connectors = components.findGUIFromApp(appDomain) ?: return
		for (c in connectors) {
			components.remove(c)
			c.closeActivity()
			c.disconnect()
		}
		delay(200.milliseconds)
	}

	suspend fun launchAppFromAndroid(appDomain: String): AppGUIComponent? {
		whenInitialized()
		val (connectorId, entrypoint) = core.coreFns.launchAppFromAndroid(appDomain)
		return if (connectorId == "proceed-to-launcher") {
			null
		} else {
			components.makeAppGUIComponent(connectorId, appDomain, entrypoint)
		}
	}

	fun processURL(url: String) {
		scope.launch {
			whenInitialized()
			core.coreFns.processURL(url)
		}
	}

	fun processURLBeforeLogin(url: String): String? {
		return scope.execBlocking {
			whenInitialized()
			core.coreFns.processURLBeforeLogin(url)
		}
	}

	val notificationsCoreFns get(): CallsIntoCore.NotificationsFns {
		return core.coreFns.notifications
	}

	abstract inner class ComponentConnector(
		val appDomain: String,
		val entrypoint: String,
		val connectorId: String,
		protected val ipcToCore: PortIntoJSEngine
	) {

		fun listObjPath(objPath: Array<String>): Array<String> {
			return core.coreFns.listObjPathInConnector(connectorId, objPath)
		}

	}

	inner class AppGUIComponentConnector(
		appDomain: String,
		entrypoint: String,
		connectorId: String,
		ipcToCore: PortIntoJSEngine
	) : ComponentConnector(appDomain, entrypoint, connectorId, ipcToCore) {

		private val isUIActive = AtomicBoolean(false)
		private lateinit var closeUI: () -> Unit
		private lateinit var focusUI: () -> Unit
		private var whenUISet: CompletableDeferred<Unit?>? = CompletableDeferred()

		init {
			Log.d("w3n", ".\n \uD83E\uDD16 AppGUIComponentConnector created for $appDomain$entrypoint, " +
				"connector $connectorId")
		}

		fun attachGUI(gui: WebView, appResources: GetAppResource, urlHash: String?): () -> Unit {
			val listCoreObjPath: ListCoreObjPath = { pathJSON ->
				listObjPath(pathJSON)
			}
			// Passing url chunk after entrypoint, as this is the way to pass parameters to startup app.
			// Yet, this isn't a way for commands passing to other apps, cause path messes up loading that should
			// occur from entrypoint, and we don't want to sanitize inputs here, instead for other apps commands
			// are passed via respective CAP(s).
			val urlTailPart = if (urlHash == null) { entrypoint } else { "$entrypoint#$urlHash" }
			return gui.setup3NWeb(appDomain, urlTailPart, appResources, ipcToCore, listCoreObjPath) { closeUI() }
		}

		fun setActive(isActive: Boolean) {
			isUIActive.set(isActive)
		}

		fun setUICallbacks(
			close: () -> Unit,
			focus: () -> Unit
		) {
			closeUI = close
			focusUI = focus
			whenUISet?.complete(null)
			whenUISet = null
		}

		suspend fun ensureActivityConnected(timeout: Duration = 500.milliseconds) {
			Log.d("w3n", ".\nensureActivityConnected, p 0, $appDomain$entrypoint connector $connectorId")
			try {
				withTimeout(timeout) {
					whenUISet?.await()
				}
			} catch (exc: TimeoutCancellationException) {
				throw Exception("Timeout on waiting for initialization of $appDomain$entrypoint connector $connectorId")
			}
		}

		fun disconnect() {
			try {
				if (components.remove(this)) {
					core.coreFns.onComponentClosedInAndroid(connectorId)
					ipcToCore.close()
				}
			} catch (err: Throwable) {
				Log.d("w3n",
					"error thrown in disconnect of activity $appDomain$entrypoint:\n${err.stackTrace.joinToString("\n")}"
				)
			}
		}

		fun closeActivity() {
			try {
				if (this::closeUI.isInitialized) {
					closeUI()
				} else {
					whenUISet?.completeExceptionally(Exception("Is already closed"))
					Log.d("w3n", "\ncan't close activity for $appDomain$entrypoint connectorId $connectorId as" +
						" it is not initialized")

				}
			} catch (err: Throwable) {
				Log.d("w3n",
					"error thrown in closing activity $appDomain$entrypoint:\n${err.stackTrace.joinToString("\n")}"
				)
			}
		}
		fun focusActivity() {
			try {
				if (this::focusUI.isInitialized) {
					focusUI()
				} else {
					Log.d("w3n", "\ncan't focus activity for $appDomain$entrypoint connectorId $connectorId as" +
						" it is not initialized")
					scope.launch {
						ensureActivityConnected(50.milliseconds)
						focusUI()
					}
				}
			} catch (err: Throwable) {
				Log.d("w3n",
					"error thrown in focusing activity $appDomain$entrypoint:\n${err.stackTrace.joinToString("\n")}"
				)
				disconnect()
			}
		}

	}

	fun startDenoComponent(connectorId: String, appDomain: String, entrypoint: String) {
		components.makeAndStartAppDenoComponent(connectorId, appDomain, entrypoint)
	}

	fun stopDenoComponent(connectorId: String) {
		scope.launch {
			delay(10.milliseconds)
			val c = components.find(connectorId)
			if (c is AppComponentConnector) {
				c.disconnectAndStopJSEngine()
				components.remove(c)
			}
		}
	}

	inner class AppComponentConnector (
		appDomain: String,
		entrypoint: String,
		connectorId: String,
		ipcToCore: PortIntoJSEngine,
		makeComponentRunner: (fnsForApp: FnsForAppInJS) -> AppComponentRunner
	) : ComponentConnector(appDomain, entrypoint, connectorId, ipcToCore) {

		val componentRunner = makeComponentRunner(this.FnsForAppInJS())

		fun disconnectAndStopJSEngine() {
			if (components.remove(this)) {
				core.coreFns.onComponentClosedInAndroid(connectorId)
				ipcToCore.close()
				componentRunner.js.close()
			}
		}

		inner class FnsForAppInJS {

			val listCoreObjPathOp: ListCoreObjPathOp = { objPath ->
				listObjPath(objPath)
			}

			val disconnectFromCoreOp: DisconnectFromCoreOp = {
				executor.execute {
					disconnectAndStopJSEngine()
				}
			}

		}

	}

	private inner class Components {

		private val byIds = ConcurrentHashMap<String, ComponentConnector>()

		fun find(connectorId: String): ComponentConnector? {
			return byIds[connectorId]
		}

		fun findGUIFromApp(appDomain: String): List<AppGUIComponentConnector>? {
			val found = mutableListOf<AppGUIComponentConnector>()
			byIds.forEach { (_, c) ->
				if ((c.appDomain == appDomain) && (c is AppGUIComponentConnector)) {
					found.add(c)
				}
			}
			return if (found.isEmpty()) { null } else { found }
		}

		private fun ensureUniqueIdAndMakeIpcToCore(connectorId: String): PortIntoJSEngine {
			val ipcToCore = core.makePort("c-$connectorId")
			core.coreFns.attachComponentPortToConnector(connectorId)
			return ipcToCore
		}

		/**
		 * This is for core to add
		 */
		fun makeAndStartAppDenoComponent(connectorId: String, appDomain: String, entrypoint: String) {
			val ipcToCore = ensureUniqueIdAndMakeIpcToCore(connectorId)
			val deno = AppComponentConnector(appDomain, entrypoint, connectorId, ipcToCore) { fnsForApp ->
				AppComponentRunner(
					appDomain, entrypoint,
					readBytesFromAppCodeFS(connectorId, entrypoint).readToString(),
					jsBox.createIsolate(), jsHas, executor, scope, assets,
					makeAppInjectedFns(fnsForApp),
					ipcToCore
				)
			}
			byIds[connectorId] = deno
			deno.componentRunner.start()
		}

		fun remove(connector: AppComponentConnector): Boolean {
			return byIds.remove(connector.connectorId, connector)
		}

		fun remove(connector: AppGUIComponentConnector): Boolean {
			return byIds.remove(connector.connectorId, connector)
		}

		fun makeAppGUIComponent(connectorId: String, appDomain: String, entrypoint: String): AppGUIComponentConnector {
			val ipcToCore = ensureUniqueIdAndMakeIpcToCore(connectorId)
			val gui = AppGUIComponentConnector(appDomain, entrypoint, connectorId, ipcToCore)
			byIds[connectorId] = gui
			return gui
		}

	}

}

typealias ListCoreObjPath = (objPath: Array<String>) -> Array<String>

typealias FnsForAppInJS = JSRunner.AppComponentConnector.FnsForAppInJS

typealias AppGUIComponent = JSRunner.AppGUIComponentConnector
