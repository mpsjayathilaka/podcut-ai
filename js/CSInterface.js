/**************************************************************************************************
 *
 * ADOBE SYSTEMS INCORPORATED
 * Copyright 2013 Adobe Systems Incorporated
 * All Rights Reserved.
 *
 * NOTICE: Adobe permits you to use, modify, and distribute this file in accordance with the
 * terms of the Adobe license agreement accompanying it. If you have received this file from a
 * source other than Adobe, then your use, modification, or distribution of it requires the prior
 * written permission of Adobe.
 *
 * CSInterface - v11.2.0
 *
 **************************************************************************************************/

/**
 * Stores constants for the window types supported by the CSXS infrastructure.
 */
function CSXSWindowType() {}
CSXSWindowType._PANEL = "Panel";
CSXSWindowType._MODELESS = "Modeless";
CSXSWindowType._MODAL_DIALOG = "ModalDialog";

/**
 * @class Version
 * Defines a version number with major, minor, micro, and special components.
 */
function Version(major, minor, micro, special) {
    this.major = major;
    this.minor = minor;
    this.micro = micro;
    this.special = special;
}
Version.MAX_NUM = 999999999;

/**
 * @class VersionBound
 * Defines a boundary for a version range.
 */
function VersionBound(version, inclusive) {
    this.version = version;
    this.inclusive = inclusive;
}

/**
 * @class VersionRange
 * Defines a range of versions using a lower boundary and optional upper boundary.
 */
function VersionRange(lowerBound, upperBound) {
    this.lowerBound = lowerBound;
    this.upperBound = upperBound;
}

/**
 * @class Runtime
 * Represents a runtime related to the CEP infrastructure.
 */
function Runtime(name, versionRange) {
    this.name = name;
    this.versionRange = versionRange;
}

/**
 * @class Extension
 * Encapsulates a CEP-based extension to an Adobe application.
 */
function Extension(id, name, mainPath, basePath, windowType, width, height, minWidth, minHeight, maxWidth, maxHeight,
    defaultExtensionDataXml, specialExtensionDataXml, requiredRuntimeList, isAutoVisible, isPluginExtension) {
    this.id = id;
    this.name = name;
    this.mainPath = mainPath;
    this.basePath = basePath;
    this.windowType = windowType;
    this.width = width;
    this.height = height;
    this.minWidth = minWidth;
    this.minHeight = minHeight;
    this.maxWidth = maxWidth;
    this.maxHeight = maxHeight;
    this.defaultExtensionDataXml = defaultExtensionDataXml;
    this.specialExtensionDataXml = specialExtensionDataXml;
    this.requiredRuntimeList = requiredRuntimeList;
    this.isAutoVisible = isAutoVisible;
    this.isPluginExtension = isPluginExtension;
}

/**
 * @class CSEvent
 * A standard JavaScript event, the base class for CEP events.
 */
function CSEvent(type, scope, appId, extensionId) {
    this.type = type;
    this.scope = scope;
    this.appId = appId;
    this.extensionId = extensionId;
}
CSEvent.prototype.data = "";

/**
 * @class SystemPath
 * Stores operating-system-specific location constants for use in the CSInterface.getSystemPath() method.
 */
function SystemPath() {}
SystemPath.USER_DATA = "userData";
SystemPath.COMMON_FILES = "commonFiles";
SystemPath.MY_DOCUMENTS = "myDocuments";
SystemPath.APPLICATION = "application";
SystemPath.EXTENSION = "extension";
SystemPath.HOST_APPLICATION = "hostApplication";

/**
 * @class ColorType
 * Stores color-type constants.
 */
function ColorType() {}
ColorType.RGB = "rgb";
ColorType.GRADIENT = "gradient";
ColorType.NONE = "none";

/**
 * @class RGBColor
 * Stores an RGB color with red, green, blue, and alpha values.
 */
function RGBColor(red, green, blue, alpha) {
    this.red = red;
    this.green = green;
    this.blue = blue;
    this.alpha = alpha;
}

/**
 * @class Direction
 * A point value in which the y component is 0 and the x component is positive or negative for a right or left direction.
 */
function Direction(x, y) {
    this.x = x;
    this.y = y;
}

/**
 * @class GradientStop
 * Stores gradient stop information.
 */
function GradientStop(offset, rgbColor) {
    this.offset = offset;
    this.rgbColor = rgbColor;
}

/**
 * @class GradientColor
 * Stores gradient color information.
 */
function GradientColor(type, direction, numStops, arrGradientStop) {
    this.type = type;
    this.direction = direction;
    this.numStops = numStops;
    this.arrGradientStop = arrGradientStop;
}

/**
 * @class UIColor
 * Stores color information, including the type, anti-alias level, and specific color values.
 */
function UIColor(type, antialiasLevel, color) {
    this.type = type;
    this.antialiasLevel = antialiasLevel;
    this.color = color;
}

/**
 * @class AppSkinInfo
 * Stores window-skin properties, such as color and font.
 */
function AppSkinInfo(baseFontFamily, baseFontSize, appBarBackgroundColor, panelBackgroundColor,
    appBarBackgroundColorSRGB, panelBackgroundColorSRGB, systemHighlightColor) {
    this.baseFontFamily = baseFontFamily;
    this.baseFontSize = baseFontSize;
    this.appBarBackgroundColor = appBarBackgroundColor;
    this.panelBackgroundColor = panelBackgroundColor;
    this.appBarBackgroundColorSRGB = appBarBackgroundColorSRGB;
    this.panelBackgroundColorSRGB = panelBackgroundColorSRGB;
    this.systemHighlightColor = systemHighlightColor;
}

/**
 * @class HostEnvironment
 * Stores information about the environment in which the extension is loaded.
 */
function HostEnvironment(appName, appVersion, appLocale, appUILocale, appId, isAppOnline, appSkinInfo) {
    this.appName = appName;
    this.appVersion = appVersion;
    this.appLocale = appLocale;
    this.appUILocale = appUILocale;
    this.appId = appId;
    this.isAppOnline = isAppOnline;
    this.appSkinInfo = appSkinInfo;
}

/**
 * @class HostCapabilities
 * Stores information about the host capabilities.
 */
function HostCapabilities(EXTENDED_PANEL_MENU, EXTENDED_PANEL_ICONS, DELEGATE_APE_ENGINE,
    SUPPORT_HTML_EXTENSIONS, DISABLE_FLASH_EXTENSIONS) {
    this.EXTENDED_PANEL_MENU = EXTENDED_PANEL_MENU;
    this.EXTENDED_PANEL_ICONS = EXTENDED_PANEL_ICONS;
    this.DELEGATE_APE_ENGINE = DELEGATE_APE_ENGINE;
    this.SUPPORT_HTML_EXTENSIONS = SUPPORT_HTML_EXTENSIONS;
    this.DISABLE_FLASH_EXTENSIONS = DISABLE_FLASH_EXTENSIONS;
}

/**
 * @class ApiVersion
 * Stores current api version.
 */
function ApiVersion(major, minor, micro) {
    this.major = major;
    this.minor = minor;
    this.micro = micro;
}

/**
 * @class MenuItemStatus
 * Stores flyout menu item status.
 */
function MenuItemStatus(menuItemLabel, enabled, checked) {
    this.menuItemLabel = menuItemLabel;
    this.enabled = enabled;
    this.checked = checked;
}

/**
 * @class ContextMenuItemStatus
 * Stores the status of the context menu item.
 */
function ContextMenuItemStatus(menuItemID, enabled, checked) {
    this.menuItemID = menuItemID;
    this.enabled = enabled;
    this.checked = checked;
}

/**
 * @class CSInterface
 * This is the entry point to the CEP extensibility infrastructure.
 */
function CSInterface() {}

CSInterface.THEME_COLOR_CHANGED_EVENT = "com.adobe.csxs.events.ThemeColorChanged";
CSInterface.prototype.hostEnvironment = window.__adobe_cep__ ? JSON.parse(window.__adobe_cep__.getHostEnvironment()) : null;

CSInterface.prototype.getHostEnvironment = function () {
    this.hostEnvironment = window.__adobe_cep__ ? JSON.parse(window.__adobe_cep__.getHostEnvironment()) : null;
    return this.hostEnvironment;
};

CSInterface.prototype.closeExtension = function () {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.closeExtension();
    }
};

CSInterface.prototype.getSystemPath = function (pathType) {
    if (!window.__adobe_cep__) {
        return "";
    }
    var path = decodeURI(window.__adobe_cep__.getSystemPath(pathType));
    var OSVersion = this.getOSInformation();
    if (OSVersion.indexOf("Windows") >= 0) {
        path = path.replace("file:///", "");
    } else if (OSVersion.indexOf("Mac") >= 0) {
        path = path.replace("file://", "");
    }
    return path;
};

CSInterface.prototype.evalScript = function (script, callback) {
    if (callback === null || callback === undefined) {
        callback = function (result) {};
    }
    if (window.__adobe_cep__) {
        window.__adobe_cep__.evalScript(script, callback);
    } else {
        callback("EvalScript error.");
    }
};

CSInterface.prototype.getApplicationID = function () {
    return this.hostEnvironment ? this.hostEnvironment.appId : "";
};

CSInterface.prototype.getHostCapabilities = function () {
    if (!window.__adobe_cep__) {
        return null;
    }
    return JSON.parse(window.__adobe_cep__.getHostCapabilities());
};

CSInterface.prototype.dispatchEvent = function (event) {
    if (typeof event.data === "object") {
        event.data = JSON.stringify(event.data);
    }
    if (window.__adobe_cep__) {
        window.__adobe_cep__.dispatchEvent(event);
    }
};

CSInterface.prototype.addEventListener = function (type, listener, obj) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.addEventListener(type, listener, obj);
    }
};

CSInterface.prototype.removeEventListener = function (type, listener, obj) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.removeEventListener(type, listener, obj);
    }
};

CSInterface.prototype.requestOpenExtension = function (extensionId, params) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.requestOpenExtension(extensionId, params);
    }
};

CSInterface.prototype.getExtensions = function (extensionIds) {
    if (!window.__adobe_cep__) {
        return [];
    }
    var extensionIdsStr = JSON.stringify(extensionIds);
    var extensionsStr = window.__adobe_cep__.getExtensions(extensionIdsStr);
    return JSON.parse(extensionsStr);
};

CSInterface.prototype.getNetworkPreferences = function () {
    if (!window.__adobe_cep__) {
        return null;
    }
    return JSON.parse(window.__adobe_cep__.getNetworkPreferences());
};

CSInterface.prototype.initResourceBundle = function () {
    if (!window.__adobe_cep__) {
        return {};
    }
    var resourceBundle = JSON.parse(window.__adobe_cep__.initResourceBundle());
    var resElms = document.querySelectorAll("[data-locale]");
    for (var n = 0; n < resElms.length; n++) {
        var elm = resElms[n];
        var resKey = elm.getAttribute("data-locale");
        if (resKey) {
            for (var key in resourceBundle) {
                if (key.indexOf(resKey) === 0) {
                    var resValue = resourceBundle[key];
                    if (key.length === resKey.length) {
                        elm.innerHTML = resValue;
                    } else if ("." === key.charAt(resKey.length)) {
                        var attrKey = key.substring(resKey.length + 1);
                        elm[attrKey] = resValue;
                    }
                }
            }
        }
    }
    return resourceBundle;
};

CSInterface.prototype.dumpInstallationInfo = function () {
    return window.__adobe_cep__ ? window.__adobe_cep__.dumpInstallationInfo() : "";
};

CSInterface.prototype.getOSInformation = function () {
    var userAgent = navigator.userAgent;
    if ((navigator.platform === "Win32") || (navigator.platform === "Windows")) {
        var winBit = "";
        if (userAgent.indexOf("Windows") > -1) {
            if (userAgent.indexOf("WOW64") > -1 || userAgent.indexOf("Win64") > -1) {
                winBit = " 64-bit";
            } else {
                winBit = " 32-bit";
            }
        }
        return "Windows" + winBit;
    } else if ((navigator.platform === "MacIntel") || (navigator.platform === "Macintosh")) {
        return "Mac OS X";
    }
    return "Unknown Operation System";
};

CSInterface.prototype.openURLInDefaultBrowser = function (url) {
    if (window.cep && window.cep.util) {
        return window.cep.util.openURLInDefaultBrowser(url);
    }
    return -1;
};

CSInterface.prototype.getExtensionID = function () {
    return window.__adobe_cep__ ? window.__adobe_cep__.getExtensionId() : "";
};

CSInterface.prototype.getScaleFactor = function () {
    return window.__adobe_cep__ ? window.__adobe_cep__.getScaleFactor() : 1;
};

CSInterface.prototype.setScaleFactorChangedHandler = function (handler) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.setScaleFactorChangedHandler(handler);
    }
};

CSInterface.prototype.getCurrentApiVersion = function () {
    if (!window.__adobe_cep__) {
        return new ApiVersion(11, 2, 0);
    }
    return JSON.parse(window.__adobe_cep__.getCurrentApiVersion());
};

CSInterface.prototype.setPanelFlyoutMenu = function (menu) {
    if (typeof menu !== "string") {
        return;
    }
    if (window.__adobe_cep__) {
        window.__adobe_cep__.invokeSync("setPanelFlyoutMenu", menu);
    }
};

CSInterface.prototype.updatePanelMenuItem = function (menuItemLabel, enabled, checked) {
    if (!window.__adobe_cep__) {
        return false;
    }
    var itemStatus = new MenuItemStatus(menuItemLabel, enabled, checked);
    return window.__adobe_cep__.invokeSync("updatePanelMenuItem", JSON.stringify(itemStatus));
};

CSInterface.prototype.setContextMenu = function (menu, callback) {
    if (typeof menu !== "string" || !window.__adobe_cep__) {
        return;
    }
    window.__adobe_cep__.invokeAsync("setContextMenu", menu, callback);
};

CSInterface.prototype.setContextMenuByJSON = function (menu, callback) {
    if (typeof menu !== "string" || !window.__adobe_cep__) {
        return;
    }
    window.__adobe_cep__.invokeAsync("setContextMenuByJSON", menu, callback);
};

CSInterface.prototype.updateContextMenuItem = function (menuItemID, enabled, checked) {
    if (!window.__adobe_cep__) {
        return;
    }
    var itemStatus = new ContextMenuItemStatus(menuItemID, enabled, checked);
    window.__adobe_cep__.invokeSync("updateContextMenuItem", JSON.stringify(itemStatus));
};

CSInterface.prototype.isWindowVisible = function () {
    return window.__adobe_cep__ ? window.__adobe_cep__.invokeSync("isWindowVisible", "") : true;
};

CSInterface.prototype.resizeContent = function (width, height) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.resizeContent(width, height);
    }
};

CSInterface.prototype.registerInvalidCertificateCallback = function (callback) {
    if (window.__adobe_cep__) {
        return window.__adobe_cep__.registerInvalidCertificateCallback(callback);
    }
};

CSInterface.prototype.registerKeyEventsInterest = function (keyEventsInterest) {
    if (window.__adobe_cep__) {
        return window.__adobe_cep__.registerKeyEventsInterest(keyEventsInterest);
    }
};

CSInterface.prototype.setWindowTitle = function (title) {
    if (window.__adobe_cep__) {
        window.__adobe_cep__.invokeSync("setWindowTitle", title);
    }
};

CSInterface.prototype.getWindowTitle = function () {
    return window.__adobe_cep__ ? window.__adobe_cep__.invokeSync("getWindowTitle", "") : "";
};
