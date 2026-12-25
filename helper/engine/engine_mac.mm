// The Mac engine: runs the network with Metal (MPSGraph, built into macOS 12 and later), so it works on Apple and
// Intel Macs and needs nothing else installed. stream.h has the rest.
#import <Foundation/Foundation.h>
#import <Metal/Metal.h>
#import <MetalPerformanceShaders/MetalPerformanceShaders.h>
#import <MetalPerformanceShadersGraph/MetalPerformanceShadersGraph.h>

#include <csignal>
#include <fstream>
#include <unistd.h>

#include "stream.h"

namespace {

using Floats = std::vector<uint16_t>;       // half floats, passed on untouched

// One step of the network, as convert_model.py wrote it.
struct Layer {
    enum Kind : uint32_t { Conv = 0, PRelu = 1, Shrink = 2 };
    uint32_t kind, out, in, side;
    Floats weights, bias;
};

std::vector<Layer> read_layers(const char* path) {
    std::ifstream file(path, std::ios::binary);
    auto take = [&](void* to, size_t size) {
        if (!file.read(static_cast<char*>(to), std::streamsize(size))) throw std::runtime_error("the model file is damaged or missing");
    };
    uint32_t head[2];
    take(head, sizeof head);
    if (head[0] != 0x31474B53 || head[1] > 1000) throw std::runtime_error("not a model file");      // "SKG1"
    std::vector<Layer> layers(head[1]);
    for (auto& layer : layers) {
        uint32_t about[4];
        take(about, sizeof about);
        layer = {about[0], about[1], about[2], about[3], {}, {}};
        const uint64_t count = uint64_t(layer.out) * layer.in * layer.side * layer.side;
        if (layer.kind > Layer::Shrink || count == 0 || count > 10'000'000) throw std::runtime_error("not a model file");
        layer.weights.resize(count);
        take(layer.weights.data(), count * 2);
        if (layer.kind == Layer::Conv) {
            layer.bias.resize(layer.out);
            take(layer.bias.data(), layer.bias.size() * 2);
        }
    }
    return layers;
}

class MacNet : public sakuga::Net {
public:
    MacNet(const std::vector<Layer>& layers, id<MTLDevice> card, int width, int height, int scale) {
        @autoreleasepool {
            MPSShape* small = @[@1, @(height), @(width), @3];
            MPSShape* big = @[@1, @(height * scale), @(width * scale), @3];
            const size_t size = size_t(width) * height * 3;
            queue_ = [card newCommandQueue];
            id<MTLBuffer> from = [card newBufferWithLength:size options:MTLResourceStorageModeShared];
            id<MTLBuffer> to = [card newBufferWithLength:size * scale * scale options:MTLResourceStorageModeShared];
            if (!queue_ || !from || !to) throw std::runtime_error("the graphics card is out of memory");
            in = static_cast<uint8_t*>(from.contents);
            out = static_cast<const uint8_t*>(to.contents);
            input_ = @[[[MPSGraphTensorData alloc] initWithMTLBuffer:from shape:small dataType:MPSDataTypeUInt8]];
            output_ = @[[[MPSGraphTensorData alloc] initWithMTLBuffer:to shape:big dataType:MPSDataTypeUInt8]];

            graph_ = [MPSGraph new];
            MPSGraphTensor* pixels = [graph_ placeholderWithShape:small dataType:MPSDataTypeUInt8 name:@"pixels"];
            MPSGraphTensor* upscaled = build(layers, pixels, width, height, scale);
            program_ = [graph_ compileWithDevice:[MPSGraphDevice deviceWithMTLDevice:card]
                                           feeds:@{pixels: [[MPSGraphShapedType alloc] initWithShape:small dataType:MPSDataTypeUInt8]}
                                   targetTensors:@[upscaled]
                                targetOperations:nil
                           compilationDescriptor:nil];
            if (!program_) throw std::runtime_error("the graphics card can't run the network");
            how_ = [MPSGraphExecutableExecutionDescriptor new];
            how_.waitUntilCompleted = YES;
        }
    }

    void run() override {
        @autoreleasepool {
            __block NSError* problem = nil;
            dispatch_semaphore_t told = dispatch_semaphore_create(0);       // errors only come through the handler
            how_.completionHandler = ^(NSArray<MPSGraphTensorData*>*, NSError* error) {
                problem = error;
                dispatch_semaphore_signal(told);
            };
            NSArray* done = [program_ runWithMTLCommandQueue:queue_ inputsArray:input_ resultsArray:output_ executionDescriptor:how_];
            if (dispatch_semaphore_wait(told, dispatch_time(DISPATCH_TIME_NOW, 30 * NSEC_PER_SEC)) != 0) throw std::runtime_error("the graphics card didn't answer");
            if (problem) throw std::runtime_error(problem.localizedDescription.UTF8String ?: "the graphics card stopped");
            if (!done) throw std::runtime_error("the graphics card gave nothing back");
        }
    }

private:
    MPSGraphTensor* numbers(const Floats& values, MPSShape* shape) {
        NSData* data = [NSData dataWithBytes:values.data() length:values.size() * 2];
        return [graph_ constantWithData:data shape:shape dataType:MPSDataTypeFloat16];
    }

    MPSGraphTensor* number(double value) { return [graph_ constantWithScalar:value dataType:MPSDataTypeFloat16]; }

    MPSGraphTensor* convolve(MPSGraphTensor* x, MPSGraphTensor* weights, NSUInteger stride, NSUInteger edge) {
        auto* how = [MPSGraphConvolution2DOpDescriptor descriptorWithStrideInX:stride strideInY:stride dilationRateInX:1 dilationRateInY:1 groups:1
                                                                   paddingLeft:edge paddingRight:edge paddingTop:edge paddingBottom:edge
                                                                  paddingStyle:MPSGraphPaddingStyleExplicit
                                                                    dataLayout:MPSGraphTensorNamedDataLayoutNCHW
                                                                 weightsLayout:MPSGraphTensorNamedDataLayoutOIHW];
        return [graph_ convolution2DWithSourceTensor:x weightsTensor:weights descriptor:how name:nil];
    }

    // (n, side*side, h, w) -> (n, 1, h*side, w*side): every pixel's channels become a square.
    MPSGraphTensor* spread(MPSGraphTensor* x, int n, int side, int height, int width) {
        x = [graph_ reshapeTensor:x withShape:@[@(n), @(side), @(side), @(height), @(width)] name:nil];     // n a b h w
        x = [graph_ transposeTensor:x dimension:1 withDimension:3 name:nil];                                // n h b a w
        x = [graph_ transposeTensor:x dimension:2 withDimension:3 name:nil];                                // n h a b w
        x = [graph_ transposeTensor:x dimension:3 withDimension:4 name:nil];                                // n h a w b
        return [graph_ reshapeTensor:x withShape:@[@(n), @1, @(height * side), @(width * side)] name:nil];
    }

    // The same steps as build() in convert_model.py. The three colours go through the end as three separate pictures.
    MPSGraphTensor* build(const std::vector<Layer>& layers, MPSGraphTensor* pixels, int width, int height, int scale) {
        MPSGraphTensor* x = [graph_ castTensor:pixels toType:MPSDataTypeFloat16 name:nil];
        x = [graph_ multiplicationWithPrimaryTensor:x secondaryTensor:number(1.0 / 255) name:nil];
        x = [graph_ transposeTensor:x dimension:1 withDimension:3 name:nil];     // 1 3 w h
        x = [graph_ transposeTensor:x dimension:2 withDimension:3 name:nil];     // 1 3 h w
        MPSGraphTensor* first = [graph_ reshapeTensor:x withShape:@[@3, @1, @(height), @(width)] name:nil];
        const Layer* shrink = nullptr;
        for (const auto& layer : layers) {
            if (layer.kind == Layer::Shrink) {
                shrink = &layer;
            } else if (layer.kind == Layer::Conv) {
                x = convolve(x, numbers(layer.weights, @[@(layer.out), @(layer.in), @(layer.side), @(layer.side)]), 1, layer.side / 2);
                x = [graph_ additionWithPrimaryTensor:x secondaryTensor:numbers(layer.bias, @[@1, @(layer.out), @1, @1]) name:nil];
            } else {
                x = [graph_ leakyReLUWithTensor:x alphaTensor:numbers(layer.weights, @[@1, @(layer.out), @1, @1]) name:nil];
            }
        }
        // What came out is what to add to the picture blown up 4x with plain square pixels.
        x = [graph_ reshapeTensor:x withShape:@[@3, @16, @(height), @(width)] name:nil];
        x = [graph_ additionWithPrimaryTensor:x secondaryTensor:first name:nil];
        x = spread(x, 3, 4, height, width);
        if (scale != 4) {
            if (!shrink || int(shrink->out) != scale * scale) throw std::runtime_error("this model is for another size");
            x = [graph_ padTensor:x withPaddingMode:MPSGraphPaddingModeClampToEdge
                      leftPadding:@[@0, @0, @1, @1] rightPadding:@[@0, @0, @1, @1] constantValue:0 name:nil];
            x = convolve(x, numbers(shrink->weights, @[@(shrink->out), @1, @(shrink->side), @(shrink->side)]), 4, 0);
            x = spread(x, 3, scale, height, width);
        }
        x = [graph_ reshapeTensor:x withShape:@[@1, @3, @(height * scale), @(width * scale)] name:nil];
        x = [graph_ transposeTensor:x dimension:2 withDimension:3 name:nil];     // 1 3 w h
        x = [graph_ transposeTensor:x dimension:1 withDimension:3 name:nil];     // 1 h w 3
        x = [graph_ multiplicationWithPrimaryTensor:x secondaryTensor:number(255) name:nil];
        x = [graph_ additionWithPrimaryTensor:x secondaryTensor:number(0.5) name:nil];
        x = [graph_ clampWithTensor:x minValueTensor:number(0) maxValueTensor:number(255) name:nil];
        return [graph_ castTensor:x toType:MPSDataTypeUInt8 name:@"upscaled"];
    }

    id<MTLCommandQueue> queue_;
    MPSGraph* graph_;
    MPSGraphExecutable* program_;
    MPSGraphExecutableExecutionDescriptor* how_;
    NSArray<MPSGraphTensorData*>*input_, *output_;
};

id<MTLDevice> open_card() {
    id<MTLDevice> card = MTLCreateSystemDefaultDevice();
    if (!card) throw std::runtime_error("no Metal graphics card");
    fprintf(stderr, "card: %s\n", card.name.UTF8String);
    return card;
}

}  // namespace

int main(int argc, char** argv) {
    signal(SIGPIPE, SIG_IGN);       // a reader that goes away shows up as a failed write instead
    setvbuf(stdin, nullptr, _IOFBF, 1 << 20);
    int code = 1;
    try {
        @autoreleasepool {
            const sakuga::Size size{argc > 2 ? atoi(argv[2]) : 0, argc > 3 ? atoi(argv[3]) : 0, argc > 4 ? atoi(argv[4]) : 0};
            if (argc < 5) {
                fputs("usage: SakugaEngine <model.weights> <width> <height> <scale> [sessions] < frames > frames\n", stderr);
                code = 2;
            } else if (!size.fine()) {
                fputs("error: frame size not supported\n", stderr);
                code = 2;
            } else {
                const auto layers = read_layers(argv[1]);
                id<MTLDevice> card = open_card();
                code = sakuga::upscale_stream(size, argc > 5 ? atoi(argv[5]) : 0, [&](int width, int height) {
                    return std::make_unique<MacNet>(layers, card, width, height, size.scale);
                });
            }
        }
    } catch (std::exception const& e) {
        fprintf(stderr, "error: %s\n", e.what());
    }
    fflush(stdout);
    fflush(stderr);
    _exit(code);
}
