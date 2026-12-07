"""PyInstaller 打包入口：先初始化多进程支持，再启动桌面后端。"""

from multiprocessing import freeze_support

from app.desktop import main

if __name__ == "__main__":
    freeze_support()
    main()
