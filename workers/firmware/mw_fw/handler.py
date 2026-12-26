from mw_engine import main

from .build import build
from .verify import verify

if __name__ == "__main__":
    main({"fw.build": build, "verify.firmware": verify})
