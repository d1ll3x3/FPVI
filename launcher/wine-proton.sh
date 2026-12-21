#!/usr/bin/env bash
# Wine for the official Vodka launcher (VODKA_RUNNER=wine, WINE=this file): the same Proton,
# libraries and graphics settings that larp-perf/play.sh uses, applied only to the Wine
# process so the launcher window itself keeps the system libraries.
# FPVI_PROTON: Proton folder (set by abrir-windows.sh).
set -euo pipefail
proton=${FPVI_PROTON:?FPVI_PROTON is not set}
export LD_LIBRARY_PATH="$proton/files/lib/x86_64-linux-gnu${LD_LIBRARY_PATH:+:$LD_LIBRARY_PATH}"
export WINEFSYNC=${WINEFSYNC:-1} WINEDEBUG=${WINEDEBUG:--all}
export WINEDLLOVERRIDES=${WINEDLLOVERRIDES:-'mmdevapi=b;d3d11,d3d12,d3d12core,dxgi=n;d3dcompiler_47=n,b;winemenubuilder.exe=d'}
export AMD_VULKAN_ICD=${AMD_VULKAN_ICD:-RADV}
case ",${RADV_EXPERIMENTAL:-}," in
  *,transfer_queue,*) ;;
  ,,) export RADV_EXPERIMENTAL=transfer_queue ;;
  *) export RADV_EXPERIMENTAL="$RADV_EXPERIMENTAL,transfer_queue" ;;
esac
if [[ -n ${FPVI_GPU_CACHE:-} ]]; then
  export MESA_SHADER_CACHE_DIR="$FPVI_GPU_CACHE/mesa-cache" MESA_SHADER_CACHE_MAX_SIZE=6G
  export VKD3D_SHADER_CACHE_PATH="$FPVI_GPU_CACHE/vkd3d-cache"
fi
export VKD3D_CONFIG=${VKD3D_CONFIG:-pipeline_library_app_cache}
export VKD3D_DISABLE_EXTENSIONS=${VKD3D_DISABLE_EXTENSIONS-VK_EXT_descriptor_heap}
root=$(dirname "$(dirname "$(readlink -f "$0")")")
vk_osd_dir="$root/integrations/vulkan-osd/build"
if [[ ${FPVI_NO_VK_OSD:-0} != 1 && -f "$vk_osd_dir/VkLayer_FPVI_osd.json" && -f "$vk_osd_dir/libVkLayer_FPVI_osd.so" ]]; then
  case ":${VK_ADD_LAYER_PATH:-}:" in
    *":$vk_osd_dir:"*) ;;
    ::) export VK_ADD_LAYER_PATH="$vk_osd_dir" ;;
    *) export VK_ADD_LAYER_PATH="$vk_osd_dir:$VK_ADD_LAYER_PATH" ;;
  esac
  case ":${VK_INSTANCE_LAYERS:-}:" in
    *:VK_LAYER_FPVI_osd:*) ;;
    ::) export VK_INSTANCE_LAYERS="VK_LAYER_FPVI_osd" ;;
    *) export VK_INSTANCE_LAYERS="$VK_INSTANCE_LAYERS:VK_LAYER_FPVI_osd" ;;
  esac
fi
exec "$proton/files/bin/wine" "$@"
