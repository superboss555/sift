#pragma once

#ifdef _WIN32
#define NOMINMAX
#include <windows.h>
#include <shobjidl.h>
#include <filesystem>
#include <memory>
#include <stdexcept>
#include <vector>

namespace sift {
inline std::vector<std::filesystem::path> pick_files(bool multiple, bool folders = false) {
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
    if ((!folders && FAILED(dialog->SetFileTypes(1, &filter)))
        || FAILED(dialog->SetOptions(FOS_FORCEFILESYSTEM | FOS_PATHMUSTEXIST
                                    | (folders ? FOS_PICKFOLDERS : FOS_FILEMUSTEXIST)
                                    | (multiple ? FOS_ALLOWMULTISELECT : 0)))) {
        throw std::runtime_error("Could not configure the Windows file picker");
    }
    const auto shown = dialog->Show(nullptr);
    if (shown == HRESULT_FROM_WIN32(ERROR_CANCELLED)) return {};
    IShellItemArray* selected{};
    if (FAILED(shown) || FAILED(dialog->GetResults(&selected))) {
        throw std::runtime_error("Could not retrieve the selected files");
    }
    const auto release_array = [](IShellItemArray* value) { value->Release(); };
    const std::unique_ptr<IShellItemArray, decltype(release_array)> items(selected, release_array);
    const auto release_item = [](IShellItem* value) { value->Release(); };
    DWORD count{};
    if (FAILED(items->GetCount(&count))) throw std::runtime_error("Could not count the selected files");
    std::vector<std::filesystem::path> paths;
    paths.reserve(count);
    for (DWORD i = 0; i < count; ++i) {
        IShellItem* selected_item{};
        if (FAILED(items->GetItemAt(i, &selected_item))) throw std::runtime_error("Could not retrieve the selected file");
        const std::unique_ptr<IShellItem, decltype(release_item)> item(selected_item, release_item);
        PWSTR raw{};
        if (FAILED(item->GetDisplayName(SIGDN_FILESYSPATH, &raw))) {
            throw std::runtime_error("Could not retrieve the selected file path");
        }
        const std::unique_ptr<wchar_t, decltype(&CoTaskMemFree)> path(raw, &CoTaskMemFree);
        paths.emplace_back(path.get());
    }
    return paths;
}
}
#endif
