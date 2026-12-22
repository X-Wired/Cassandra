from neural_worker import CPU, THREADS, serve


class PyTorch:
    name = "pytorch"

    def __init__(self):
        import torch

        self.torch = torch
        self.version = torch.__version__
        torch.set_num_threads(THREADS)
        torch.set_num_interop_threads(1)

    def devices(self):
        torch = self.torch
        devices = [CPU]
        try:
            count = torch.cuda.device_count() if torch.cuda.is_available() else 0
        except RuntimeError:
            count = 0
        for index in range(count):
            device = f"cuda:{index}"
            try:
                value = torch.ones((2, 2), device=device, requires_grad=True)
                (value @ value).sum().backward()
                torch.cuda.synchronize(device)
                devices.append(dict(id=device, label=torch.cuda.get_device_name(index)))
            except RuntimeError:
                continue
        return devices

    def resolve_device(self, selection):
        if selection == "cpu":
            return CPU
        devices = self.devices()
        if selection == "auto":
            return devices[1] if len(devices) > 1 else CPU
        for device in devices:
            if device["id"] == selection:
                return device
        raise ValueError("The selected CUDA device is unavailable. Choose Auto or CPU.")

    def model(self, request, inputs, outputs, device):
        return DenseModel(self.torch, request, inputs, outputs, device)

    def load(self, description, inputs, outputs):
        """Rebuild the saved network on CPU and load its weights."""
        torch = self.torch
        network = build_network(torch, description, inputs, outputs)
        network.load_state_dict(torch.load("model.pt", map_location="cpu", weights_only=True))
        return SavedModel(torch, network)


def build_network(torch, request, inputs, outputs):
    prevention = (request.get("data_options") or {}).get("overfitting") or {}
    dropout = prevention.get("dropout_rate", 0)
    activations = {"relu": torch.nn.ReLU, "tanh": torch.nn.Tanh, "sigmoid": torch.nn.Sigmoid}
    modules = []
    for layer in request["hidden_layers"]:
        modules.extend([torch.nn.Linear(inputs, layer["units"]), activations[layer["activation"]]()])
        if dropout:
            modules.append(torch.nn.Dropout(dropout))
        inputs = layer["units"]
    modules.append(torch.nn.Linear(inputs, outputs))
    return torch.nn.Sequential(*modules)


class SavedModel:
    def __init__(self, torch, network):
        self.torch = torch
        self.network = network.eval()

    def predict(self, x):
        with self.torch.inference_mode():
            return self.network(self.torch.as_tensor(x)).numpy()


class DenseModel:
    def __init__(self, torch, request, inputs, outputs, device):
        self.torch = torch
        self.device = device
        self.classification = request["task"] == "classification"
        settings = request["training"]
        prevention = (request.get("data_options") or {}).get("overfitting") or {}
        self.l2 = prevention.get("l2", 0)
        torch.manual_seed(settings["seed"])
        self.network = build_network(torch, request, inputs, outputs).to(device)
        optimizer = torch.optim.Adam if settings["optimizer"] == "adam" else torch.optim.SGD
        self.optimizer = optimizer(self.network.parameters(), lr=settings["learning_rate"])
        self.loss = torch.nn.CrossEntropyLoss() if self.classification else torch.nn.MSELoss()

    def train_batch(self, x, y):
        self.network.train()
        self.optimizer.zero_grad(set_to_none=True)
        output = self.network(self.torch.as_tensor(x, device=self.device))
        target = self.torch.as_tensor(y, device=self.device)
        loss = self.loss(output if self.classification else output[:, 0], target)
        if self.l2:
            loss = loss + self.l2 * sum(layer.weight.square().sum() for layer in self.network
                                       if isinstance(layer, self.torch.nn.Linear))
        loss.backward()
        self.optimizer.step()

    def predict(self, x):
        self.network.eval()
        with self.torch.inference_mode():
            return self.network(self.torch.as_tensor(x, device=self.device)).cpu().numpy()

    def weights(self):
        return [layer.weight.detach().cpu().numpy() for layer in self.network
                if isinstance(layer, self.torch.nn.Linear)]

    def checkpoint(self):
        return {key: value.detach().to(device="cpu", copy=True)
                for key, value in self.network.state_dict().items()}

    def restore(self, checkpoint):
        self.network.load_state_dict(checkpoint)

    def save(self):
        self.torch.save({key: value.cpu() for key, value in self.network.state_dict().items()}, "model.pt")


if __name__ == "__main__":
    serve(PyTorch)
