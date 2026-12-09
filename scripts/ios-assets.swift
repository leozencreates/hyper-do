// Renders the iOS app icon (1024, opaque, full bleed) and the launch image (2732, the mark centred on the app
// background) from the same shapes as public/icon.svg. Run from the repo root:  swift scripts/ios-assets.swift
import CoreGraphics
import Foundation
import ImageIO
import UniformTypeIdentifiers

func render(size: Int, markScale: CGFloat) -> CGImage {
  let space = CGColorSpace(name: CGColorSpace.sRGB)!
  let ctx = CGContext(data: nil, width: size, height: size, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
  let s = CGFloat(size)
  ctx.setFillColor(CGColor(srgbRed: 0x0f / 255, green: 0x11 / 255, blue: 0x17 / 255, alpha: 1))
  ctx.fill(CGRect(x: 0, y: 0, width: s, height: s))
  // SVG space: 512 × 512, y down → flip, then scale the mark around the centre
  ctx.translateBy(x: s / 2, y: s / 2)
  ctx.scaleBy(x: s / 512 * markScale, y: -s / 512 * markScale)
  ctx.translateBy(x: -256, y: -256)
  ctx.setFillColor(CGColor(srgbRed: 0xff / 255, green: 0x8a / 255, blue: 0x3d / 255, alpha: 1))
  ctx.fillEllipse(in: CGRect(x: 106, y: 106, width: 300, height: 300))
  ctx.setStrokeColor(CGColor(srgbRed: 0x1a / 255, green: 0x0d / 255, blue: 0x04 / 255, alpha: 1))
  ctx.setLineWidth(40)
  ctx.setLineCap(.round)
  ctx.setLineJoin(.round)
  ctx.move(to: CGPoint(x: 190, y: 262))
  ctx.addLine(to: CGPoint(x: 236, y: 308))
  ctx.addLine(to: CGPoint(x: 328, y: 204))
  ctx.strokePath()
  return ctx.makeImage()!
}

func write(_ image: CGImage, _ path: String) {
  let dest = CGImageDestinationCreateWithURL(URL(fileURLWithPath: path) as CFURL, UTType.png.identifier as CFString, 1, nil)!
  CGImageDestinationAddImage(dest, image, nil)
  guard CGImageDestinationFinalize(dest) else { fatalError("could not write \(path)") }
  print(path)
}

let assets = "ios/App/App/Assets.xcassets"
write(render(size: 1024, markScale: 1), "\(assets)/AppIcon.appiconset/AppIcon-512@2x.png")
let splash = render(size: 2732, markScale: 0.22)
for name in ["splash-2732x2732.png", "splash-2732x2732-1.png", "splash-2732x2732-2.png"] { write(splash, "\(assets)/Splash.imageset/\(name)") }
