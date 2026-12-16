// 只运行本应用签名内的 pilot.py。无命令行解释器、用户 site、当前目录或环境变量导入。
#include <Python.h>
#include <CoreFoundation/CoreFoundation.h>
#include <Security/Security.h>
#include <limits.h>
#include <mach-o/dyld.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

static int verified(const char *bundle) {
    CFURLRef url = CFURLCreateFromFileSystemRepresentation(
        NULL, (const UInt8 *)bundle, (CFIndex)strlen(bundle), true);
    if (!url) return 0;
    SecStaticCodeRef app = NULL;
    OSStatus status = SecStaticCodeCreateWithPath(url, kSecCSDefaultFlags, &app);
    CFRelease(url);
    if (status != errSecSuccess) return 0;
    status = SecStaticCodeCheckValidity(app, kSecCSStrictValidate, NULL);
    CFRelease(app);
    return status == errSecSuccess;
}

static void check(PyStatus status) {
    if (PyStatus_Exception(status)) Py_ExitStatusException(status);
}

static void module_path(PyConfig *config, const char *path) {
    wchar_t *wide = Py_DecodeLocale(path, NULL);
    if (!wide) exit(70);
    check(PyWideStringList_Append(&config->module_search_paths, wide));
    PyMem_RawFree(wide);
}

int main(int argc, char **argv) {
    (void)argv;
    if (argc != 1) return 64;
    char raw[PATH_MAX], executable[PATH_MAX], bundle[PATH_MAX];
    uint32_t size = sizeof(raw);
    if (_NSGetExecutablePath(raw, &size) != 0 || !realpath(raw, executable)) return 70;
    const char *suffix = "/Contents/MacOS/PilotBrain";
    size_t length = strlen(executable);
    if (length <= strlen(suffix)) return 70;
    length -= strlen(suffix);
    if (strcmp(executable + length, suffix) != 0) return 70;
    memcpy(bundle, executable, length);
    bundle[length] = '\0';
    if (!verified(bundle)) return 77;

    char home[PATH_MAX], script[PATH_MAX], stdlib[PATH_MAX], brain[PATH_MAX], vendor[PATH_MAX];
    if (snprintf(home, PATH_MAX, "%s/Contents/Resources", bundle) >= PATH_MAX ||
        snprintf(script, PATH_MAX, "%s/brain/pilot.py", home) >= PATH_MAX ||
        snprintf(stdlib, PATH_MAX, "%s/stdlib.zip", home) >= PATH_MAX ||
        snprintf(brain, PATH_MAX, "%s/brain", home) >= PATH_MAX ||
        snprintf(vendor, PATH_MAX, "%s/vendor/freefall/py", home) >= PATH_MAX) return 70;

    PyPreConfig pre;
    PyPreConfig_InitIsolatedConfig(&pre);
    pre.utf8_mode = 1;
    check(Py_PreInitialize(&pre));

    PyConfig config;
    PyConfig_InitIsolatedConfig(&config);
    config.site_import = 0;
    config.write_bytecode = 0;
    config.buffered_stdio = 0;
    config.module_search_paths_set = 1;
    check(PyConfig_SetBytesString(&config, &config.home, home));
    check(PyConfig_SetBytesString(&config, &config.program_name, executable));
    check(PyConfig_SetBytesString(&config, &config.executable, executable));
    check(PyConfig_SetBytesString(&config, &config.run_filename, script));
    char *args[] = {script};
    check(PyConfig_SetBytesArgv(&config, 1, args));
    module_path(&config, stdlib);
    module_path(&config, brain);
    module_path(&config, vendor);
    check(Py_InitializeFromConfig(&config));
    PyConfig_Clear(&config);
    return Py_RunMain();
}
