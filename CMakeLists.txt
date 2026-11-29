cmake_minimum_required(VERSION 3.16)
project(gerbv_node LANGUAGES C CXX)

# efa/gerbv 源：默认 vendor/gerbv；可用 -DGERBV_SRC=… 覆盖
if(NOT DEFINED GERBV_SRC OR GERBV_SRC STREQUAL "")
  set(GERBV_SRC "${CMAKE_CURRENT_SOURCE_DIR}/vendor/gerbv/src")
else()
  # 允许传 vendor/gerbv 根或 …/src
  if(EXISTS "${GERBV_SRC}/gerbv.h")
    # already …/src
  elseif(EXISTS "${GERBV_SRC}/src/gerbv.h")
    set(GERBV_SRC "${GERBV_SRC}/src")
  endif()
endif()
if(NOT EXISTS "${GERBV_SRC}/gerbv.h")
  message(FATAL_ERROR
    "gerbv.h not found under GERBV_SRC=${GERBV_SRC}. "
    "Run: npm run ensure-gerbv")
endif()

set(NODE_ADDON_DIR "${CMAKE_CURRENT_SOURCE_DIR}")

# glib-2.0 / cairo：Unix 用 pkg-config；Windows 优先 vcpkg / CMAKE_PREFIX_PATH
# 优先 vendor/min-cairo-prefix 静态精简 Cairo（无 X11/fontconfig），瘦身 prebuild
# 可用 -DMIN_CAIRO_PREFIX=… 覆盖（如 darwin-x64 交叉前缀）
if(NOT MIN_CAIRO_PREFIX)
  set(MIN_CAIRO_PREFIX "${CMAKE_CURRENT_SOURCE_DIR}/vendor/min-cairo-prefix")
endif()
find_package(PkgConfig)
if(PkgConfig_FOUND)
  pkg_check_modules(GLIB IMPORTED_TARGET glib-2.0)
endif()

set(GERBV_CAIRO_STATIC FALSE)
if(EXISTS "${MIN_CAIRO_PREFIX}/lib/libcairo.a")
  # export_png uses #include <cairo.h> → need .../include/cairo on the path
  set(MIN_CAIRO_INCLUDE_DIR "${MIN_CAIRO_PREFIX}/include/cairo")
  if(NOT EXISTS "${MIN_CAIRO_INCLUDE_DIR}/cairo.h")
    set(MIN_CAIRO_INCLUDE_DIR "${MIN_CAIRO_PREFIX}/include")
  endif()
  set(MIN_CAIRO_LIB "${MIN_CAIRO_PREFIX}/lib/libcairo.a")
  set(MIN_PIXMAN_LIB "${MIN_CAIRO_PREFIX}/lib/libpixman-1.a")
  # Prefer static libpng（含 min-cairo 前缀内交叉编的 x86_64 png）
  set(_png_static_candidates
    "${MIN_CAIRO_PREFIX}/lib/libpng16.a"
    "${MIN_CAIRO_PREFIX}/lib/libpng.a"
    "/opt/homebrew/opt/libpng/lib/libpng16.a"
    "/usr/local/opt/libpng/lib/libpng16.a"
    "/usr/lib/x86_64-linux-gnu/libpng16.a"
    "/usr/lib/aarch64-linux-gnu/libpng16.a"
    "/usr/lib64/libpng16.a"
    "/usr/lib/libpng16.a"
    "$ENV{MSYS2_ROOT}/mingw64/lib/libpng16.a"
    "C:/msys64/mingw64/lib/libpng16.a")
  set(MIN_PNG_LIB "")
  foreach(_p ${_png_static_candidates})
    if(EXISTS "${_p}")
      set(MIN_PNG_LIB "${_p}")
      break()
    endif()
  endforeach()
  if(NOT MIN_PNG_LIB)
    find_library(MIN_PNG_LIB NAMES png16 png libpng16)
  endif()
  set(MIN_Z_LIB "")
  foreach(_p "$ENV{MSYS2_ROOT}/mingw64/lib/libz.a" "C:/msys64/mingw64/lib/libz.a")
    if(EXISTS "${_p}")
      set(MIN_Z_LIB "${_p}")
      break()
    endif()
  endforeach()
  if(NOT MIN_Z_LIB)
    find_library(MIN_Z_LIB NAMES z zlib)
  endif()
  if(EXISTS "${MIN_CAIRO_INCLUDE_DIR}/cairo.h" AND EXISTS "${MIN_PIXMAN_LIB}")
    add_library(PkgConfig::CAIRO INTERFACE IMPORTED)
    set(_min_cairo_libs "${MIN_CAIRO_LIB};${MIN_PIXMAN_LIB}")
    if(MIN_PNG_LIB)
      list(APPEND _min_cairo_libs "${MIN_PNG_LIB}")
    endif()
    if(MIN_Z_LIB)
      list(APPEND _min_cairo_libs "${MIN_Z_LIB}")
    else()
      list(APPEND _min_cairo_libs z)
    endif()
    if(APPLE)
      list(APPEND _min_cairo_libs
        "-framework CoreFoundation"
        "-framework CoreGraphics"
        "-framework CoreText"
        "-framework ImageIO")
    elseif(WIN32)
      # cairo 的 GDI 合成器用 AlphaBlend（在 msimg32.dll）
      list(APPEND _min_cairo_libs msimg32)
    endif()
    set_target_properties(PkgConfig::CAIRO PROPERTIES
      INTERFACE_INCLUDE_DIRECTORIES "${MIN_CAIRO_INCLUDE_DIR}"
      INTERFACE_LINK_LIBRARIES "${_min_cairo_libs}")
    set(GERBV_CAIRO_STATIC TRUE)
    message(STATUS "Using static min-cairo: ${MIN_CAIRO_PREFIX} (png=${MIN_PNG_LIB})")
  endif()
endif()

if(NOT TARGET PkgConfig::CAIRO AND PkgConfig_FOUND)
  pkg_check_modules(CAIRO IMPORTED_TARGET cairo)
endif()
if(NOT TARGET PkgConfig::CAIRO)
  find_path(CAIRO_INCLUDE_DIR cairo.h PATH_SUFFIXES cairo)
  find_library(CAIRO_LIBRARY NAMES cairo)
  if(NOT CAIRO_INCLUDE_DIR OR NOT CAIRO_LIBRARY)
    message(FATAL_ERROR
      "cairo not found. Run: node scripts/ensure-min-cairo.js "
      "(or brew/apt install cairo / vcpkg install cairo)")
  endif()
  add_library(PkgConfig::CAIRO INTERFACE IMPORTED)
  set_target_properties(PkgConfig::CAIRO PROPERTIES
    INTERFACE_INCLUDE_DIRECTORIES "${CAIRO_INCLUDE_DIR}"
    INTERFACE_LINK_LIBRARIES "${CAIRO_LIBRARY}")
endif()
if(NOT TARGET PkgConfig::GLIB)
  find_package(unofficial-glib CONFIG QUIET)
  if(TARGET unofficial::glib::glib)
    add_library(PkgConfig::GLIB INTERFACE IMPORTED)
    set_target_properties(PkgConfig::GLIB PROPERTIES
      INTERFACE_LINK_LIBRARIES "unofficial::glib::glib")
  else()
    find_path(GLIB_INCLUDE_DIR glib.h PATH_SUFFIXES glib-2.0)
    find_path(GLIBCONFIG_INCLUDE_DIR glibconfig.h
      PATH_SUFFIXES glib-2.0/include lib/glib-2.0/include)
    find_library(GLIB_LIBRARY NAMES glib-2.0 glib)
    if(NOT GLIB_INCLUDE_DIR OR NOT GLIB_LIBRARY)
      message(FATAL_ERROR
        "glib-2.0 not found. Install via brew/apt, or vcpkg install glib:x64-windows "
        "and pass -DCMAKE_TOOLCHAIN_FILE=<vcpkg>/scripts/buildsystems/vcpkg.cmake")
    endif()
    add_library(PkgConfig::GLIB INTERFACE IMPORTED)
    set_target_properties(PkgConfig::GLIB PROPERTIES
      INTERFACE_INCLUDE_DIRECTORIES "${GLIB_INCLUDE_DIR};${GLIBCONFIG_INCLUDE_DIR}"
      INTERFACE_LINK_LIBRARIES "${GLIB_LIBRARY}")
  endif()
endif()

# Node 头：-DCMAKE_JS_INC=… / -DNODE_INC=… / 自动探测
if(DEFINED NODE_INC AND NOT DEFINED CMAKE_JS_INC)
  set(CMAKE_JS_INC "${NODE_INC}")
endif()
if(NOT DEFINED CMAKE_JS_INC OR CMAKE_JS_INC STREQUAL "")
  execute_process(
    COMMAND node -p "require('path').dirname(process.execPath)+'/../include/node'"
    OUTPUT_VARIABLE _node_inc
    OUTPUT_STRIP_TRAILING_WHITESPACE
  )
  if(EXISTS "${_node_inc}/node.h" OR EXISTS "${_node_inc}/node_api.h")
    set(CMAKE_JS_INC "${_node_inc}")
  else()
    execute_process(
      COMMAND node -p "require('node-api-headers').include_dir"
      OUTPUT_VARIABLE CMAKE_JS_INC
      OUTPUT_STRIP_TRAILING_WHITESPACE
      ERROR_QUIET
    )
  endif()
endif()
if(NOT EXISTS "${CMAKE_JS_INC}/node_api.h" AND NOT EXISTS "${CMAKE_JS_INC}/node.h")
  message(FATAL_ERROR "Node headers not found (CMAKE_JS_INC=${CMAKE_JS_INC})")
endif()

# node-addon-api：本包或宿主 node_modules
set(_NAPI_INC "${CMAKE_CURRENT_SOURCE_DIR}/node_modules/node-addon-api")
if(NOT EXISTS "${_NAPI_INC}/napi.h")
  set(_NAPI_INC "${CMAKE_CURRENT_SOURCE_DIR}/../node_modules/node-addon-api")
endif()
if(NOT EXISTS "${_NAPI_INC}/napi.h")
  message(FATAL_ERROR "node-addon-api missing; run npm install in js-gerbv")
endif()

add_library(gerbv_core STATIC
  ${GERBV_SRC}/gerb_image.c
  ${GERBV_SRC}/export-rs274x.c
  ${GERBV_SRC}/export-drill.c
  ${NODE_ADDON_DIR}/src/gerber_min.c
  ${NODE_ADDON_DIR}/src/gerbv_stubs.c
)
target_include_directories(gerbv_core PUBLIC
  ${NODE_ADDON_DIR}/include
  ${NODE_ADDON_DIR}/shim
  ${GERBV_SRC}
)
target_compile_definitions(gerbv_core PUBLIC HAVE_CONFIG_H RENDER_USING_GDK)
target_link_libraries(gerbv_core PUBLIC PkgConfig::GLIB)
if(MSVC)
  target_compile_options(gerbv_core PRIVATE /W3 /wd4100 /wd4996 /utf-8)
else()
  target_compile_options(gerbv_core PRIVATE -Wno-deprecated-declarations -Wno-unused-parameter)
endif()

add_library(gerbv_node SHARED src/addon.cc src/export_png.cc)
set_target_properties(gerbv_node PROPERTIES
  PREFIX ""
  SUFFIX ".node"
  CXX_STANDARD 17
  CXX_STANDARD_REQUIRED ON
  RUNTIME_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
  LIBRARY_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
  ARCHIVE_OUTPUT_DIRECTORY "${CMAKE_BINARY_DIR}"
)
foreach(_cfg Debug Release RelWithDebInfo MinSizeRel)
  set_target_properties(gerbv_node PROPERTIES
    RUNTIME_OUTPUT_DIRECTORY_${_cfg} "${CMAKE_BINARY_DIR}"
    LIBRARY_OUTPUT_DIRECTORY_${_cfg} "${CMAKE_BINARY_DIR}"
    ARCHIVE_OUTPUT_DIRECTORY_${_cfg} "${CMAKE_BINARY_DIR}"
  )
endforeach()

target_include_directories(gerbv_node PRIVATE
  ${CMAKE_JS_INC}
  ${NODE_ADDON_DIR}/include
  ${NODE_ADDON_DIR}/shim
  ${GERBV_SRC}
  ${_NAPI_INC}
)
target_compile_definitions(gerbv_node PRIVATE NAPI_VERSION=8 HAVE_CONFIG_H RENDER_USING_GDK)
if(GERBV_CAIRO_STATIC AND WIN32)
  target_compile_definitions(gerbv_node PRIVATE CAIRO_WIN32_STATIC_BUILD)
endif()
target_link_libraries(gerbv_node PRIVATE gerbv_core PkgConfig::CAIRO)
if(APPLE)
  target_link_options(gerbv_node PRIVATE -undefined dynamic_lookup)
elseif(WIN32)
  target_compile_definitions(gerbv_node PRIVATE NOMINMAX WIN32_LEAN_AND_MEAN)
  if(NOT DEFINED CMAKE_JS_LIB OR CMAKE_JS_LIB STREQUAL "")
    execute_process(
      COMMAND node -p "require('path').dirname(process.execPath)"
      OUTPUT_VARIABLE _node_bin
      OUTPUT_STRIP_TRAILING_WHITESPACE
    )
    find_library(CMAKE_JS_LIB NAMES node PATHS "${_node_bin}" NO_DEFAULT_PATH)
  endif()
  if(CMAKE_JS_LIB)
    target_link_libraries(gerbv_node PRIVATE "${CMAKE_JS_LIB}")
  else()
    message(WARNING "node.lib not found; Windows link may fail for N-API symbols")
  endif()
endif()

install(TARGETS gerbv_node LIBRARY DESTINATION . RUNTIME DESTINATION .)
