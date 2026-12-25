// The Windows engine: runs the network with the machine learning built into Windows (Windows ML on DirectX 12),
// so it works on NVIDIA, AMD and Intel cards and needs nothing else installed. stream.h has the rest.
#include <windows.h>
#include <d3d12.h>
#include <dxgi1_6.h>
#include <fcntl.h>
#include <io.h>
#include <unknwn.h>
#include <windows.ai.machinelearning.native.h>
#include <winrt/Windows.AI.MachineLearning.h>
#include <winrt/Windows.Foundation.Collections.h>
#include <winrt/Windows.Foundation.h>

#include "stream.h"

using namespace winrt;
using namespace winrt::Windows::AI::MachineLearning;

namespace {

std::string words(hresult_error const& e) {
    char code[16];
    sprintf_s(code, "0x%08X ", unsigned(e.code()));
    return code + to_string(e.message()).substr(0, 500);
}

// The real graphics card with the most memory. Skips Windows' own software renderer.
com_ptr<ID3D12Device> open_card() {
    com_ptr<IDXGIFactory6> factory;
    check_hresult(CreateDXGIFactory2(0, IID_PPV_ARGS(factory.put())));
    com_ptr<ID3D12Device> best;
    DXGI_ADAPTER_DESC1 chosen{};
    com_ptr<IDXGIAdapter1> adapter;
    for (UINT i = 0; SUCCEEDED(factory->EnumAdapterByGpuPreference(i, DXGI_GPU_PREFERENCE_HIGH_PERFORMANCE, IID_PPV_ARGS(adapter.put()))); ++i, adapter = nullptr) {
        DXGI_ADAPTER_DESC1 desc{};
        check_hresult(adapter->GetDesc1(&desc));
        if (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) continue;
        com_ptr<ID3D12Device> device;
        if (FAILED(D3D12CreateDevice(adapter.get(), D3D_FEATURE_LEVEL_11_0, IID_PPV_ARGS(device.put())))) continue;
        if (!best || desc.DedicatedVideoMemory > chosen.DedicatedVideoMemory) {
            best = device;
            chosen = desc;
        }
    }
    if (!best) throw hresult_error(E_FAIL, L"no DirectX 12 graphics card");
    fprintf(stderr, "card: %s\n", to_string(chosen.Description).c_str());
    return best;
}

LearningModelDevice make_device(ID3D12Device* card) {
    D3D12_COMMAND_QUEUE_DESC desc{};
    desc.Type = D3D12_COMMAND_LIST_TYPE_DIRECT;
    com_ptr<ID3D12CommandQueue> queue;
    check_hresult(card->CreateCommandQueue(&desc, IID_PPV_ARGS(queue.put())));
    auto factory = get_activation_factory<LearningModelDevice, ILearningModelDeviceFactoryNative>();
    com_ptr<::IUnknown> device;
    check_hresult(factory->CreateFromD3D12CommandQueue(queue.get(), device.put()));
    return device.as<LearningModelDevice>();
}

BYTE* pixels_of(TensorUInt8Bit const& tensor, size_t expected) {
    BYTE* data = nullptr;
    UINT32 size = 0;
    check_hresult(tensor.as<ITensorNative>()->GetBuffer(&data, &size));
    if (size != expected) throw hresult_error(E_FAIL, L"unexpected frame size");
    return data;
}

class WindowsNet : public sakuga::Net {
public:
    WindowsNet(const wchar_t* model, ID3D12Device* card, int width, int height, int scale) try {
        LearningModelSessionOptions options;
        options.OverrideNamedDimension(L"height", uint32_t(height));
        options.OverrideNamedDimension(L"width", uint32_t(width));
        session_ = LearningModelSession(LearningModel::LoadFromFilePath(model), make_device(card), options);
        binding_ = LearningModelBinding(session_);
        input_ = TensorUInt8Bit::Create({1, height, width, 3});
        output_ = TensorUInt8Bit::Create({1, int64_t(height) * scale, int64_t(width) * scale, 3});
        const size_t size = size_t(width) * height * 3;
        in = pixels_of(input_, size);
        out = pixels_of(output_, size * scale * scale);
    } catch (hresult_error const& e) {
        throw std::runtime_error(words(e));
    }

    void run() override try {
        binding_.Bind(L"pixels", input_);
        binding_.Bind(L"upscaled", output_);
        auto result = session_.Evaluate(binding_, L"");
        if (!result.Succeeded()) throw hresult_error(result.ErrorStatus());
    } catch (hresult_error const& e) {
        throw std::runtime_error(words(e));
    }

private:
    LearningModelSession session_{nullptr};
    LearningModelBinding binding_{nullptr};
    TensorUInt8Bit input_{nullptr}, output_{nullptr};
};

// Says which file a crash happened in, so it can be found in someone's log. The app then uses its other engine.
LONG WINAPI crashed(EXCEPTION_POINTERS* info) {
    const void* at = info->ExceptionRecord->ExceptionAddress;
    HMODULE module = nullptr;
    wchar_t name[MAX_PATH] = L"?";
    if (GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT, LPCWSTR(at), &module)) {
        GetModuleFileNameW(module, name, MAX_PATH);
    }
    char text[MAX_PATH + 100];
    const int size = sprintf_s(text, "\nerror: crash 0x%08lX in %ls+0x%llX\n", info->ExceptionRecord->ExceptionCode, name,
                               static_cast<unsigned long long>(static_cast<const char*>(at) - reinterpret_cast<const char*>(module)));
    DWORD written = 0;
    if (size > 0) WriteFile(GetStdHandle(STD_ERROR_HANDLE), text, DWORD(size), &written, nullptr);
    TerminateProcess(GetCurrentProcess(), 3);
    return EXCEPTION_EXECUTE_HANDLER;
}

int run(int argc, wchar_t** argv) {
    if (argc < 5) {
        fputs("usage: SakugaEngine <model.onnx> <width> <height> <scale> [sessions] < frames > frames\n", stderr);
        return 2;
    }
    const sakuga::Size size{_wtoi(argv[2]), _wtoi(argv[3]), _wtoi(argv[4])};
    if (!size.fine()) {
        fputs("error: frame size not supported\n", stderr);
        return 2;
    }
    auto card = open_card();
    return sakuga::upscale_stream(size, argc > 5 ? _wtoi(argv[5]) : 0, [&](int width, int height) {
        init_apartment();
        return std::make_unique<WindowsNet>(argv[1], card.get(), width, height, size.scale);
    });
}

}  // namespace

int wmain(int argc, wchar_t** argv) {
    SetUnhandledExceptionFilter(crashed);
    SetEnvironmentVariableW(L"CUDA_VISIBLE_DEVICES", nullptr);     // NVIDIA's DirectX driver crashes when this hides its card
    _setmode(_fileno(stdin), _O_BINARY);
    _setmode(_fileno(stdout), _O_BINARY);
    setvbuf(stdin, nullptr, _IOFBF, 1 << 20);
    int code = 1;
    try {
        init_apartment();
        code = run(argc, argv);
    } catch (hresult_error const& e) {
        fprintf(stderr, "error: %s\n", words(e).c_str());
    } catch (std::exception const& e) {
        fprintf(stderr, "error: %s\n", e.what());
    }
    fflush(stderr);
    _exit(code);    // skip driver clean-up, which can take a while
}
