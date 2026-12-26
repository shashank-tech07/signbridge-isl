"""Spatial CNN and bidirectional GRU for landmark sequences."""
import torch
from torch import nn


class SpatialGRU(nn.Module):
    def __init__(self, classes):
        super().__init__()
        self.spatial = nn.Sequential(nn.Conv2d(2, 32, (5, 1), stride=(2, 1), padding=(2, 0)),
                                     nn.BatchNorm2d(32), nn.ReLU(),
                                     nn.Conv2d(32, 48, (3, 1), stride=(2, 1), padding=(1, 0)),
                                     nn.BatchNorm2d(48), nn.ReLU(),
                                     nn.AvgPool2d((2, 1), stride=(2, 1)))
        self.project = nn.Sequential(nn.Linear(48 * 6 + 2, 128), nn.ReLU(), nn.Dropout(.15))
        self.gru = nn.GRU(128, 96, batch_first=True, bidirectional=True)
        self.head = nn.Sequential(nn.Dropout(.25), nn.Linear(192 * 2, classes))

    def forward(self, x):
        batch = x.shape[0]
        spatial = self.spatial(x[:, :102].reshape(batch, 51, 2, 32).permute(0, 2, 1, 3))
        spatial = spatial.permute(0, 3, 1, 2).reshape(batch, 32, -1)
        features = self.project(torch.cat((spatial, x[:, -2:].transpose(1, 2)), dim=2))
        sequence, _ = self.gru(features)
        return self.head(torch.cat((sequence.mean(dim=1), sequence.amax(dim=1)), dim=1))
