import CoreGraphics
import CoreImage
import Foundation
import ImageIO
import IOSurface
import UniformTypeIdentifiers

private let sharedImageContext = CIContext(options: [.useSoftwareRenderer: false])

func encodePNG(surface: IOSurfaceRef) throws -> Data {
  let image = CIImage(ioSurface: surface)
  guard
    let data = sharedImageContext.pngRepresentation(
      of: image,
      format: .RGBA8,
      colorSpace: CGColorSpaceCreateDeviceRGB())
  else {
    throw RPCError(.internalError, "failed to encode framebuffer as PNG")
  }
  return data
}
