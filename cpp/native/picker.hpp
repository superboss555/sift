#pragma once

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <shobjidl.h>
#include <filesystem>
#include <memory>
#include <stdexcept>

namespace sift {
inline std::filesystem::path pick_csv() {
    if (FAILED(CoInitializeEx(nullptr, COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE))) {
        throw std::runtime_error("Could not initialize the Windows file picker");
    }
    struct Apartment { ~Apartment() { CoUninitialize(); } } apartment;
    IFileOpenDialog* dialog{};
    if (FAILED(CoCreateInstance(CLSID_FileOpenDialog, nullptr, CLSCTX_INPROC_SERVER,
                                IID_PPV_ARGS(&dialog)))) {
        throw std::runtime_error("Could not open the Windows file picker");
    }
    const auto release = [](IFileOpenDialog* value) { value->Release(); };
    const std::unique_ptr<IFileOpenDialog, decltype(release)> owned(dialog, release);
    const COMDLG_FILTERSPEC filter{L"CSV и Excel (*.csv, *.xlsx, *.xls)", L"*.csv;*.xlsx;*.xls"};
    if (FAILED(dialog->SetFileTypes(1, &filter))
        || FAILED(dialog->SetOptions(FOS_FORCEFILESYSTEM | FOS_FILEMUSTEXIST | FOS_PATHMUSTEXIST))) {
        throw std::runtime_error("Could not configure the Windows file picker");
    }
    const auto shown = dialog->Show(nullptr);
    if (shown == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
    IShellItem* selected{};
    if (FAILED(shown) || FAILED(dialog->GetResult(&selected))) {
        throw std::runtime_error("Could not retrieve the selected CSV file");
    }
    const auto release_item = [](IShellItem* value) { value->Release(); };
    const std::unique_ptr<IShellItem, decltype(release_item)> item(selected, release_item);
    PWSTR raw{};
    if (FAILED(selected->GetDisplayName(SIGDN_FILESYSPATH, &raw))) {
        throw std::runtime_error("Could not retrieve the selected CSV path");
    }
    const std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> path(raw, &CoTaskMemFree);
    return std::filesystem::path(path.get());
}
}
#endif
