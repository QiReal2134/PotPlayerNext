// Local test-fixture remuxer. Uses FFmpeg's public remux API sequence, not transcoding.
// Reference: https://ffmpeg.org/doxygen/8.0/remux_8c-example.html
// No network input, explicit transcoder/encoder creation, global PATH changes or UI interaction.
#define WIN32_LEAN_AND_MEAN
#define NOMINMAX
#include <windows.h>
#include <algorithm>
#include <chrono>
#include <filesystem>
#include <iostream>
#include <stdexcept>
#include <string>
#include <vector>
extern "C" {
#include <libavformat/avformat.h>
#include <libavcodec/avcodec.h>
#include <libavutil/avutil.h>
#include <libavutil/log.h>
}

namespace fs = std::filesystem;
constexpr uint64_t MaxBytes = 100ULL * 1024 * 1024;
constexpr int MaxPackets = 2000;

std::string Utf8(const std::wstring& value) {
    const auto size = WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), nullptr, 0, nullptr, nullptr);
    if (!size) throw std::runtime_error("Invalid UTF-16 path.");
    std::string result(size, '\0');
    if (!WideCharToMultiByte(CP_UTF8, WC_ERR_INVALID_CHARS, value.data(), static_cast<int>(value.size()), result.data(), size, nullptr, nullptr))
        throw std::runtime_error("UTF-8 path conversion failed.");
    return result;
}

bool SamePath(const fs::path& left, const fs::path& right) {
    auto a = fs::weakly_canonical(left).native();
    auto b = fs::weakly_canonical(right).native();
    return CompareStringOrdinal(a.data(), static_cast<int>(a.size()), b.data(), static_cast<int>(b.size()), TRUE) == CSTR_EQUAL;
}

bool Inside(const fs::path& path, const fs::path& root) {
    auto value = fs::weakly_canonical(path).native();
    auto prefix = fs::weakly_canonical(root).native();
    if (prefix.back() != L'\\') prefix += L'\\';
    return value.size() > prefix.size() && CompareStringOrdinal(value.data(), static_cast<int>(prefix.size()), prefix.data(), static_cast<int>(prefix.size()), TRUE) == CSTR_EQUAL;
}

struct Api {
    HMODULE util = nullptr, codec = nullptr, format = nullptr;
    DLL_DIRECTORY_COOKIE cookie = nullptr;
#define API_MEMBER(name) decltype(&::name) name = nullptr;
    API_MEMBER(avutil_version)
    API_MEMBER(avcodec_version)
    API_MEMBER(avformat_version)
    API_MEMBER(avformat_configuration)
    API_MEMBER(av_log_set_level)
    API_MEMBER(av_strerror)
    API_MEMBER(av_dict_set)
    API_MEMBER(av_dict_free)
    API_MEMBER(avformat_alloc_context)
    API_MEMBER(avformat_open_input)
    API_MEMBER(avformat_find_stream_info)
    API_MEMBER(avformat_close_input)
    API_MEMBER(avformat_alloc_output_context2)
    API_MEMBER(avformat_free_context)
    API_MEMBER(avformat_new_stream)
    API_MEMBER(avcodec_parameters_copy)
    API_MEMBER(avcodec_get_name)
    API_MEMBER(avio_open2)
    API_MEMBER(avio_closep)
    API_MEMBER(avformat_write_header)
    API_MEMBER(av_read_frame)
    API_MEMBER(av_packet_alloc)
    API_MEMBER(av_packet_free)
    API_MEMBER(av_packet_unref)
    API_MEMBER(av_packet_rescale_ts)
    API_MEMBER(av_interleaved_write_frame)
    API_MEMBER(av_write_trailer)
#undef API_MEMBER

    explicit Api(const fs::path& directory) {
        try {
            if (!SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32 | LOAD_LIBRARY_SEARCH_USER_DIRS))
                throw std::runtime_error("Cannot restrict child-process DLL search.");
            cookie = AddDllDirectory(directory.c_str());
            if (!cookie) throw std::runtime_error("Cannot register the local native dependency directory.");
            util = Load(directory / L"avutil-60.dll");
            codec = Load(directory / L"avcodec-62.dll");
            format = Load(directory / L"avformat-62.dll");
#define GET(module, name) name = reinterpret_cast<decltype(name)>(GetProcAddress(module, #name)); if (!name) throw std::runtime_error("Missing API: " #name);
            GET(util, avutil_version); GET(codec, avcodec_version); GET(format, avformat_version);
            GET(format, avformat_configuration); GET(util, av_log_set_level); GET(util, av_strerror);
            GET(util, av_dict_set); GET(util, av_dict_free);
            GET(format, avformat_alloc_context); GET(format, avformat_open_input);
            GET(format, avformat_find_stream_info); GET(format, avformat_close_input);
            GET(format, avformat_alloc_output_context2); GET(format, avformat_free_context);
            GET(format, avformat_new_stream); GET(codec, avcodec_parameters_copy); GET(codec, avcodec_get_name);
            GET(format, avio_open2); GET(format, avio_closep); GET(format, avformat_write_header);
            GET(format, av_read_frame); GET(codec, av_packet_alloc); GET(codec, av_packet_free);
            GET(codec, av_packet_unref); GET(codec, av_packet_rescale_ts);
            GET(format, av_interleaved_write_frame); GET(format, av_write_trailer);
#undef GET
            if (avutil_version() != LIBAVUTIL_VERSION_INT || avcodec_version() != LIBAVCODEC_VERSION_INT || avformat_version() != LIBAVFORMAT_VERSION_INT)
                throw std::runtime_error("FFmpeg runtime/header versions are not identical.");
            if (std::string(avformat_configuration()).find("--disable-encoders") == std::string::npos)
                throw std::runtime_error("Expected the verified decoder-only FFmpeg package.");
            av_log_set_level(AV_LOG_ERROR);
        }
        catch (...) { Cleanup(); throw; }
    }
    Api(const Api&) = delete;
    Api& operator=(const Api&) = delete;
    ~Api() { Cleanup(); }
    void Cleanup() {
        if (format) { FreeLibrary(format); format = nullptr; }
        if (codec) { FreeLibrary(codec); codec = nullptr; }
        if (util) { FreeLibrary(util); util = nullptr; }
        if (cookie) { RemoveDllDirectory(cookie); cookie = nullptr; }
    }
    static HMODULE Load(const fs::path& path) {
        auto module = LoadLibraryExW(path.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
        if (!module) throw std::runtime_error("Cannot load verified native DLL (Win32 " + std::to_string(GetLastError()) + ").");
        return module;
    }
    void Check(int value, const char* operation) const {
        if (value >= 0) return;
        char message[AV_ERROR_MAX_STRING_SIZE] = {};
        av_strerror(value, message, sizeof(message));
        throw std::runtime_error(std::string(operation) + ": " + message);
    }
};

struct Deadline {
    std::chrono::steady_clock::time_point end = std::chrono::steady_clock::now() + std::chrono::seconds(20);
    static int Interrupt(void* context) { return std::chrono::steady_clock::now() >= static_cast<Deadline*>(context)->end; }
    void Check() { if (Interrupt(this)) throw std::runtime_error("Fixture operation exceeded its 20-second deadline."); }
};

struct Input {
    Api& api;
    AVFormatContext* context = nullptr;
    Input(Api& api, const fs::path& file, Deadline& deadline) : api(api) {
        context = api.avformat_alloc_context();
        if (!context) throw std::runtime_error("Cannot allocate input context.");
        context->interrupt_callback = { Deadline::Interrupt, &deadline };
        context->probesize = 8 * 1024 * 1024;
        context->max_analyze_duration = 5 * AV_TIME_BASE;
        AVDictionary* options = nullptr;
        try {
            api.Check(api.av_dict_set(&options, "protocol_whitelist", "file", 0), "set local-file protocol scope");
            auto input = Utf8(file.native());
            api.Check(api.avformat_open_input(&context, input.c_str(), nullptr, &options), "open local input");
            api.av_dict_free(&options);
            api.Check(api.avformat_find_stream_info(context, nullptr), "find stream info");
        }
        catch (...) { api.av_dict_free(&options); if (context) api.avformat_close_input(&context); throw; }
    }
    ~Input() { if (context) api.avformat_close_input(&context); }
};

struct Output {
    Api& api;
    AVFormatContext* context = nullptr;
    Output(Api& api, const fs::path& file, const char* muxer, Deadline& deadline) : api(api) {
        auto target = Utf8(file.native());
        api.Check(api.avformat_alloc_output_context2(&context, nullptr, muxer, target.c_str()), "allocate output muxer");
        if (!context) throw std::runtime_error("Output muxer is unavailable.");
        context->interrupt_callback = { Deadline::Interrupt, &deadline };
        try {
            if (!(context->oformat->flags & AVFMT_NOFILE))
                api.Check(api.avio_open2(&context->pb, target.c_str(), AVIO_FLAG_WRITE, &context->interrupt_callback, nullptr), "open output");
        }
        catch (...) { Cleanup(); throw; }
    }
    void Cleanup() {
        if (context && context->pb) api.avio_closep(&context->pb);
        if (context) { api.avformat_free_context(context); context = nullptr; }
    }
    ~Output() { Cleanup(); }
};

struct Packet {
    Api& api;
    AVPacket* value;
    explicit Packet(Api& api) : api(api), value(api.av_packet_alloc()) { if (!value) throw std::runtime_error("Cannot allocate packet."); }
    ~Packet() { api.av_packet_free(&value); }
};

int wmain(int argc, wchar_t** argv) {
    try {
        if (argc != 6) throw std::runtime_error("Usage: fixture.exe workspace native-directory input output flv|matroska");
        const auto root = fs::canonical(argv[1]);
        const auto native = fs::canonical(argv[2]);
        const auto source = fs::canonical(argv[3]);
        const auto target = fs::weakly_canonical(argv[4]);
        const auto muxer = Utf8(argv[5]);
        wchar_t profile[32768] = {};
        if (!GetEnvironmentVariableW(L"USERPROFILE", profile, static_cast<DWORD>(std::size(profile)))) throw std::runtime_error("Missing local user profile.");
        const auto package = fs::path(profile) / L".nuget/packages/ffmpeginteropx.desktop.ffmpeg/8.1.2/runtimes/win-x64/native";
        if (!SamePath(native, package)) throw std::runtime_error("Only the fixed FFmpeg 8.1.2 native dependency directory is accepted.");
        if (!Inside(source, root / L"artifacts/media-smoke") || !Inside(target, root / L"artifacts/extended-video-fixtures"))
            throw std::runtime_error("Input/output paths do not match the workspace fixture scope.");
        if (!fs::is_regular_file(source) || fs::file_size(source) > MaxBytes || fs::exists(target))
            throw std::runtime_error("Input must be a <=100 MiB existing fixture; output must be new.");
        if ((muxer != "flv" || target.extension() != L".flv") && (muxer != "matroska" || target.extension() != L".mkv"))
            throw std::runtime_error("Only explicit FLV/Matroska muxers with matching suffixes are allowed.");
        Api api(native);
        Deadline deadline;
        int videoIndex = -1, audioIndex = -1, packets = 0, videoPackets = 0, audioPackets = 0;
        uint64_t payloadBytes = 0;
        double duration = 0;
        std::string videoCodec, audioCodec;
        {
            Input input(api, source, deadline);
            const auto in = input.context;
            if (in->duration <= 0 || in->duration > 20LL * AV_TIME_BASE || in->nb_streams > 32)
                throw std::runtime_error("Source duration/stream count exceeds fixture limits.");
            duration = static_cast<double>(in->duration) / AV_TIME_BASE;
            for (unsigned int i = 0; i < in->nb_streams; ++i) {
                auto parameters = in->streams[i]->codecpar;
                if (videoIndex == -1 && parameters->codec_type == AVMEDIA_TYPE_VIDEO) videoIndex = static_cast<int>(i);
                if (audioIndex == -1 && parameters->codec_type == AVMEDIA_TYPE_AUDIO) audioIndex = static_cast<int>(i);
            }
            if (videoIndex == -1 || audioIndex == -1) throw std::runtime_error("A true audio+video source is required; missing tracks are not synthesized.");
            auto video = in->streams[videoIndex]->codecpar;
            auto audio = in->streams[audioIndex]->codecpar;
            if (video->width != 640 || video->height != 480 || video->codec_id != AV_CODEC_ID_H264)
                throw std::runtime_error("Expected the existing 640x480 H.264 fixture.");
            videoCodec = api.avcodec_get_name(video->codec_id);
            audioCodec = api.avcodec_get_name(audio->codec_id);
            Output output(api, target, muxer.c_str(), deadline);
            std::vector<int> mapping(in->nb_streams, -1);
            for (auto index : { videoIndex, audioIndex }) {
                auto outStream = api.avformat_new_stream(output.context, nullptr);
                if (!outStream) throw std::runtime_error("Cannot allocate output stream.");
                mapping[index] = outStream->index;
                api.Check(api.avcodec_parameters_copy(outStream->codecpar, in->streams[index]->codecpar), "copy codec parameters");
                outStream->codecpar->codec_tag = 0;
                outStream->time_base = in->streams[index]->time_base;
            }
            api.Check(api.avformat_write_header(output.context, nullptr), "write true container header");
            Packet packet(api);
            while (true) {
                deadline.Check();
                auto result = api.av_read_frame(in, packet.value);
                if (result == AVERROR_EOF) break;
                api.Check(result, "read encoded packet");
                if (++packets > MaxPackets) throw std::runtime_error("Input exceeded the 2000-packet limit.");
                const auto index = packet.value->stream_index;
                if (index < 0 || index >= static_cast<int>(mapping.size())) throw std::runtime_error("Invalid packet stream index.");
                if (mapping[index] < 0) { api.av_packet_unref(packet.value); continue; }
                if (packet.value->size < 0 || (payloadBytes += static_cast<uint64_t>(packet.value->size)) > MaxBytes)
                    throw std::runtime_error("Encoded payload exceeded the byte limit.");
                auto inStream = in->streams[index];
                auto outStream = output.context->streams[mapping[index]];
                if (index == videoIndex) ++videoPackets; else ++audioPackets;
                api.av_packet_rescale_ts(packet.value, inStream->time_base, outStream->time_base);
                packet.value->stream_index = mapping[index];
                packet.value->pos = -1;
                api.Check(api.av_interleaved_write_frame(output.context, packet.value), "stream-copy mux encoded packet");
                // interleaved_write_frame owns/unreferences payload even on failure.
            }
            if (videoPackets == 0 || audioPackets == 0) throw std::runtime_error("Both real video and audio packets are required.");
            api.Check(api.av_write_trailer(output.context), "write container trailer");
            output.Cleanup();
        }
        if (fs::file_size(target) > MaxBytes) throw std::runtime_error("Output exceeded the byte limit.");
        // A muxer returning success is not enough: reopen with its demuxer and read both tracks.
        Input verification(api, target, deadline);
        const auto verified = verification.context;
        if (verified->duration <= 0 || verified->duration > 20LL * AV_TIME_BASE || verified->nb_streams > 32)
            throw std::runtime_error("Remuxed duration/stream count exceeds fixture limits.");
        const auto outputDuration = static_cast<double>(verified->duration) / AV_TIME_BASE;
        bool videoOkay = false, audioOkay = false;
        for (unsigned int index = 0; index < verified->nb_streams; ++index) {
            const auto parameters = verified->streams[index]->codecpar;
            if (parameters->codec_type == AVMEDIA_TYPE_VIDEO && parameters->width == 640 && parameters->height == 480 && parameters->codec_id == AV_CODEC_ID_H264) videoOkay = true;
            if (parameters->codec_type == AVMEDIA_TYPE_AUDIO && audioCodec == api.avcodec_get_name(parameters->codec_id)) audioOkay = true;
        }
        if (!videoOkay || !audioOkay) throw std::runtime_error("Output does not preserve source audio/video codec parameters.");
        Packet packet(api);
        int verifiedPackets = 0, verifiedVideo = 0, verifiedAudio = 0;
        while (true) {
            deadline.Check();
            const auto result = api.av_read_frame(verified, packet.value);
            if (result == AVERROR_EOF) break;
            api.Check(result, "read remuxed packet");
            if (++verifiedPackets > MaxPackets) throw std::runtime_error("Output exceeded the packet limit.");
            const auto index = packet.value->stream_index;
            if (index < 0 || index >= static_cast<int>(verified->nb_streams)) throw std::runtime_error("Invalid output stream index.");
            const auto type = verified->streams[index]->codecpar->codec_type;
            if (type == AVMEDIA_TYPE_VIDEO) ++verifiedVideo;
            if (type == AVMEDIA_TYPE_AUDIO) ++verifiedAudio;
            api.av_packet_unref(packet.value);
        }
        if (verifiedVideo != videoPackets || verifiedAudio != audioPackets) throw std::runtime_error("Container round trip changed packet counts.");
        std::cout << "{\"passed\":true,\"width\":640,\"height\":480,\"durationSeconds\":" << outputDuration
            << ",\"sourceDurationSeconds\":" << duration
            << ",\"videoCodec\":\"" << videoCodec << "\",\"audioCodec\":\"" << audioCodec
            << "\",\"videoPackets\":" << videoPackets << ",\"audioPackets\":" << audioPackets
            << ",\"inputPackets\":" << packets << ",\"verifiedPackets\":" << verifiedPackets
            << ",\"payloadBytes\":" << payloadBytes << ",\"avformatVersion\":" << api.avformat_version()
            << ",\"avcodecVersion\":" << api.avcodec_version() << ",\"avutilVersion\":" << api.avutil_version() << "}\n";
        return 0;
    }
    catch (const std::exception& error) { std::cerr << "Fixture remux failed: " << error.what() << '\n'; return 1; }
}
