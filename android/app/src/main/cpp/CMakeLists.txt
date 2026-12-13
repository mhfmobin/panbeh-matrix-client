# libpanbehspeech.so: the JNI bridge (speech_jni.c) and the engine, libspeech.a (tinyasr for recognition and tinylid
# for telling the language), built for this ABI by android/tinyasr/build.sh.
cmake_minimum_required(VERSION 3.22.1)
project(panbehspeech C)

set(TINYASR ${CMAKE_CURRENT_SOURCE_DIR}/tinyasr)
add_library(speech STATIC IMPORTED)
set_target_properties(speech PROPERTIES IMPORTED_LOCATION ${TINYASR}/${ANDROID_ABI}/libspeech.a)

add_library(panbehspeech SHARED speech_jni.c)
target_include_directories(panbehspeech PRIVATE ${TINYASR}/include)
target_compile_options(panbehspeech PRIVATE -O2 -Wall)
# 16 KB pages (Android 15+ devices): the library must load on them too
target_link_options(panbehspeech PRIVATE -Wl,--gc-sections -Wl,-z,max-page-size=16384)
target_link_libraries(panbehspeech PRIVATE speech log m dl)
