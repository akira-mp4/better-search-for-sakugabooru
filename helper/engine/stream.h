// Everything about upscaling a stream of frames that is the same on Windows and Mac: reading and writing,
// cutting frames into tiles, and skipping tiles that didn't change. engine.cpp and engine_mac.mm add the graphics card.
//
//   SakugaEngine <model> <width> <height> <scale> [sessions]
//
// stdin:  raw 8-bit RGB frames, one after another
// stdout: the same frames, upscaled, in the same order
// stderr: "card: <name>", "done: <frames written>" now and then, "reused: <percent>", or "error: <what went wrong>".
//         Exit code 0 only if every frame made it.
#pragma once

#include <algorithm>
#include <atomic>
#include <chrono>
#include <climits>
#include <condition_variable>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <vector>

#if (defined(_M_X64) || defined(__SSE2__)) && !defined(SAKUGA_PLAIN)
#include <emmintrin.h>
#define SAKUGA_SSE2
#endif

namespace sakuga {

using Bytes = std::vector<uint8_t>;

constexpr int kBorder = 10;   // frames are mirrored outwards this far, so the network sees no hard edge
constexpr int kReach = 20;    // how far the network looks around a pixel (18 layers + the shrinking filter)
constexpr int kTileSide = 528, kTilePixels = 170000;   // working memory of a tile this size fits in a graphics card's cache

struct Frame {
    Bytes in, out;
    int waiting = 0;    // sessions that still have tiles to do
};
using FramePtr = std::shared_ptr<Frame>;

// Frames waiting between two threads. A small limit keeps memory use flat however long the video is.
class Queue {
public:
    explicit Queue(size_t limit) : limit_(limit) {}

    bool push(FramePtr frame) {
        std::unique_lock lock(mutex_);
        changed_.wait(lock, [&] { return items_.size() < limit_ || stopped_; });
        if (stopped_) return false;
        items_.push_back(std::move(frame));
        changed_.notify_all();
        return true;
    }

    FramePtr pop() {
        std::unique_lock lock(mutex_);
        changed_.wait(lock, [&] { return !items_.empty() || ended_ || stopped_; });
        if (stopped_ || items_.empty()) return nullptr;
        auto frame = std::move(items_.front());
        items_.pop_front();
        changed_.notify_all();
        return frame;
    }

    // Like pop, but waits until every session is done with the frame.
    FramePtr pop_finished() {
        std::unique_lock lock(mutex_);
        changed_.wait(lock, [&] { return stopped_ || (items_.empty() ? ended_ : items_.front()->waiting == 0); });
        if (stopped_ || items_.empty()) return nullptr;
        auto frame = std::move(items_.front());
        items_.pop_front();
        changed_.notify_all();
        return frame;
    }

    void finished(Frame& frame) { std::lock_guard lock(mutex_); --frame.waiting; changed_.notify_all(); }
    void end() { std::lock_guard lock(mutex_); ended_ = true; changed_.notify_all(); }     // nothing more is coming
    void stop() { std::lock_guard lock(mutex_); stopped_ = true; changed_.notify_all(); }  // give up now

private:
    size_t limit_;
    std::deque<FramePtr> items_;
    std::mutex mutex_;
    std::condition_variable changed_;
    bool ended_ = false, stopped_ = false;
};

// One dimension of the tile grid, in pixels of the mirrored frame.
struct Cut {
    int size, count, step;
    static Cut make(int length, int count) {
        int size = (length + 2 * kReach * (count - 1) + count - 1) / count;
        size = std::min(length, (size + 15) / 16 * 16);     // cards like round numbers
        return {size, count, size - 2 * kReach};
    }
    int start(int i, int length) const { return std::min(i * step, length - size); }
};

struct Tile {
    int x, y;                       // where the network looks
    int left, top, right, bottom;   // the part of the frame it is trusted for
    Bytes seen;                     // what it looked like when last upscaled
};

struct Grid {
    int width = 0, height = 0;
    std::vector<Tile> tiles;
};

inline Grid cut_into_tiles(int width, int height) {
    const int w = width + 2 * kBorder, h = height + 2 * kBorder;
    Cut across{}, down{};
    int64_t best = INT64_MAX;
    for (int nx = 1; nx <= 64; ++nx) {
        for (int ny = 1; ny <= 64; ++ny) {
            Cut a = Cut::make(w, nx), d = Cut::make(h, ny);
            if ((nx > 1 && a.step < 2 * kReach) || (ny > 1 && d.step < 2 * kReach)) continue;
            int64_t tile = int64_t(a.size) * d.size, work = tile * nx * ny;
            if (std::max(a.size, d.size) <= kTileSide && tile <= kTilePixels && work < best) best = work, across = a, down = d;
        }
    }
    Grid grid{across.size, down.size, {}};
    auto edge = [](int start, int size, int i, int count, int length, bool far_side) {
        int at = far_side ? (i + 1 == count ? start + size : start + size - kReach) : (i == 0 ? start : start + kReach);
        return std::clamp(at - kBorder, 0, length);
    };
    for (int j = 0; j < down.count; ++j) {
        for (int i = 0; i < across.count; ++i) {
            int x = across.start(i, w), y = down.start(j, h);
            grid.tiles.push_back({x, y,
                                  edge(x, across.size, i, across.count, width, false), edge(y, down.size, j, down.count, height, false),
                                  edge(x, across.size, i, across.count, width, true), edge(y, down.size, j, down.count, height, true), {}});
        }
    }
    return grid;
}

// Copies one tile's view out of a frame. Past the frame's edge the picture is mirrored.
inline void look(const Bytes& frame, int width, int height, const Tile& tile, int tw, int th, uint8_t* to) {
    auto mirror = [](int at, int length) { return at < 0 ? -at : at >= length ? 2 * (length - 1) - at : at; };
    const int from = tile.x - kBorder;
    const int inside = std::max(0, -from), until = std::min(tw, width - from);
    for (int y = 0; y < th; ++y, to += size_t(tw) * 3) {
        const uint8_t* row = frame.data() + size_t(mirror(tile.y - kBorder + y, height)) * width * 3;
        memcpy(to + size_t(inside) * 3, row + size_t(from + inside) * 3, size_t(until - inside) * 3);
        for (int x = 0; x < inside; ++x) memcpy(to + size_t(x) * 3, row + size_t(mirror(from + x, width)) * 3, 3);
        for (int x = until; x < tw; ++x) memcpy(to + size_t(x) * 3, row + size_t(mirror(from + x, width)) * 3, 3);
    }
}

// Anime holds drawings for several frames, and all that changes then is faint compression noise.
// True when no 16-byte wide, 16-row high spot moved by more than 1 step (of 255) on average, and no single value by more than 6.
inline bool looks_same(const uint8_t* a, const uint8_t* b, int stride, int rows) {
#ifdef SAKUGA_SSE2
    const __m128i most = _mm_set1_epi8(6);
    for (int top = 0; top < rows; top += 16) {
        const int bottom = std::min(rows, top + 16);
        for (int x = 0; x < stride; x += 16) {
            const int at = std::min(x, stride - 16);
            __m128i sum = _mm_setzero_si128(), over = _mm_setzero_si128();
            for (int y = top; y < bottom; ++y) {
                __m128i p = _mm_loadu_si128(reinterpret_cast<const __m128i*>(a + size_t(y) * stride + at));
                __m128i q = _mm_loadu_si128(reinterpret_cast<const __m128i*>(b + size_t(y) * stride + at));
                sum = _mm_add_epi64(sum, _mm_sad_epu8(p, q));
                over = _mm_or_si128(over, _mm_subs_epu8(_mm_or_si128(_mm_subs_epu8(p, q), _mm_subs_epu8(q, p)), most));
            }
            const int total = _mm_cvtsi128_si32(sum) + _mm_cvtsi128_si32(_mm_srli_si128(sum, 8));
            if (total > 16 * (bottom - top) || _mm_movemask_epi8(_mm_cmpeq_epi8(over, _mm_setzero_si128())) != 0xFFFF) return false;
        }
    }
#else
    for (int top = 0; top < rows; top += 16) {
        const int bottom = std::min(rows, top + 16);
        for (int x = 0; x < stride; x += 16) {
            const int at = std::min(x, stride - 16);
            int total = 0, most = 0;
            for (int y = top; y < bottom; ++y) {
                const uint8_t *p = a + size_t(y) * stride + at, *q = b + size_t(y) * stride + at;
                for (int i = 0; i < 16; ++i) {
                    const int apart = std::abs(int(p[i]) - int(q[i]));
                    total += apart;
                    most = std::max(most, apart);
                }
            }
            if (total > 16 * (bottom - top) || most > 6) return false;
        }
    }
#endif
    return true;
}

// The network, set up for one tile size on a graphics card. Throws std::runtime_error when the card can't do it.
struct Net {
    virtual ~Net() = default;
    uint8_t* in = nullptr;          // one tile of RGB pixels goes here
    const uint8_t* out = nullptr;   // and after run() the upscaled tile is here
    virtual void run() = 0;
};
using MakeNet = std::function<std::unique_ptr<Net>(int width, int height)>;     // called on the thread that will use it

inline bool read_all(uint8_t* to, size_t size, size_t& got) {
    got = 0;
    while (got < size) {
        size_t n = fread(to + got, 1, size - got, stdin);
        if (n == 0) return false;
        got += n;
    }
    return true;
}

struct Size {
    int width, height, scale;
    bool fine() const { return width >= 16 && height >= 16 && width <= 16384 && height <= 16384 && scale >= 2 && scale <= 4; }
};

// Upscales stdin to stdout. sessions = 0 picks a number that suits the scale.
inline int upscale_stream(const Size& size, int sessions, const MakeNet& make_net) {
    const int width = size.width, height = size.height, scale = size.scale;
    const size_t in_size = size_t(width) * height * 3, out_row = size_t(width) * scale * 3, out_size = out_row * height * scale;
    Grid grid = cut_into_tiles(width, height);
    // At 3x and 4x the results are big enough that copying them back holds up the card. A second session works meanwhile.
    sessions = std::clamp(sessions > 0 ? sessions : scale > 2 ? 2 : 1, 1, int(grid.tiles.size()));

    std::vector<std::unique_ptr<Queue>> todo;       // every session sees every frame, and does its own tiles
    for (int i = 0; i < sessions; ++i) todo.push_back(std::make_unique<Queue>(3));
    Queue done(4);
    std::atomic<bool> failed{false};
    std::atomic<uint64_t> looked{0}, reused{0};
    std::mutex talking;
    auto fail = [&](const char* what) {
        {
            std::lock_guard lock(talking);
            if (!failed.exchange(true)) fprintf(stderr, "error: %s\n", what);
        }
        for (auto& queue : todo) queue->stop();
        done.stop();
    };
    auto guarded = [&](auto work) {
        return [&, work] {
            try {
                work();
            } catch (std::exception const& e) {
                fail(e.what());
            }
        };
    };

    std::vector<std::thread> workers;
    for (int id = 0; id < sessions; ++id) {
        workers.emplace_back(guarded([&, id] {
            const int tw = grid.width, th = grid.height;
            const size_t tile_in = size_t(tw) * th * 3, tile_row = size_t(tw) * scale * 3;
            auto net = make_net(tw, th);
            Bytes view(tile_in);
            FramePtr before;
            while (auto frame = todo[id]->pop()) {
                for (size_t t = id; t < grid.tiles.size(); t += sessions) {
                    Tile& tile = grid.tiles[t];
                    const size_t row_bytes = size_t(tile.right - tile.left) * scale * 3;
                    const size_t at = size_t(tile.top) * scale * out_row + size_t(tile.left) * scale * 3;
                    const int rows = (tile.bottom - tile.top) * scale;
                    look(frame->in, width, height, tile, tw, th, view.data());
                    ++looked;
                    if (before && looks_same(view.data(), tile.seen.data(), tw * 3, th)) {
                        ++reused;
                        for (int y = 0; y < rows; ++y) memcpy(&frame->out[at + y * out_row], &before->out[at + y * out_row], row_bytes);
                        continue;
                    }
                    memcpy(net->in, view.data(), tile_in);
                    net->run();
                    const uint8_t* from = net->out + size_t(tile.top + kBorder - tile.y) * scale * tile_row + size_t(tile.left + kBorder - tile.x) * scale * 3;
                    for (int y = 0; y < rows; ++y) memcpy(&frame->out[at + y * out_row], from + y * tile_row, row_bytes);
                    tile.seen = view;
                }
                before = frame;
                done.finished(*frame);
            }
        }));
    }

    std::thread writer(guarded([&] {
        uint64_t written = 0;
        auto told = std::chrono::steady_clock::now();
        while (auto frame = done.pop_finished()) {
            if (fwrite(frame->out.data(), 1, out_size, stdout) != out_size || fflush(stdout) != 0) return fail("nobody is reading the output");
            ++written;
            if (auto now = std::chrono::steady_clock::now(); now - told > std::chrono::milliseconds(250)) {
                told = now;
                std::lock_guard lock(talking);
                fprintf(stderr, "done: %llu\n", static_cast<unsigned long long>(written));
                fflush(stderr);
            }
        }
    }));

    try {
        for (;;) {
            auto frame = std::make_shared<Frame>();
            frame->in.resize(in_size);
            frame->waiting = sessions;
            size_t got = 0;
            if (!read_all(frame->in.data(), in_size, got)) {
                if (got != 0) fail("the last frame was cut short");
                break;
            }
            frame->out.resize(out_size);
            bool ok = done.push(frame);
            for (auto& queue : todo) ok = ok && queue->push(frame);
            if (!ok) break;
        }
    } catch (std::exception const& e) {
        fail(e.what());
    }
    for (auto& queue : todo) queue->end();
    done.end();
    for (auto& worker : workers) worker.join();
    writer.join();
    if (looked > 0) fprintf(stderr, "reused: %llu%%\n", static_cast<unsigned long long>(100 * reused / looked));
    return failed ? 1 : 0;
}

}  // namespace sakuga
